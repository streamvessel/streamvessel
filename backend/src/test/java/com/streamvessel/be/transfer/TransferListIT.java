package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.transfer.dto.TransferDto;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

/** The list the web app polls: bounded, without the requested keys, and never missing a running job. */
@SpringBootTest
@ActiveProfiles("flyway-it")
class TransferListIT extends AbstractPostgresIT {

    private static final Instant START = Instant.parse("2026-01-01T00:00:00Z");

    @Autowired
    private TransferJobRepository repository;

    @Autowired
    private TransferService service;

    @BeforeEach
    void clear() {
        repository.deleteAll();
    }

    private static TransferJob job(long userId, TransferStatus status, int minute) {
        TransferJob job = new TransferJob();
        job.setUserId(userId);
        job.setSourceConnectionId(UUID.randomUUID());
        job.setSourceBucket("src");
        job.setSourcePrefix("a/");
        job.setSourceKeys("[\"a/one.txt\"]");
        job.setDestinationConnectionId(UUID.randomUUID());
        job.setDestinationBucket("dst");
        job.setDestinationPrefix("b/");
        job.setMode(TransferMode.MOVE);
        job.setStatus(status);
        job.setCreatedAt(START.plusSeconds(60L * minute));
        return job;
    }

    /** Every column the answer is built from, so a field left out of the query cannot pass unseen. */
    @Test
    void anEntryAnswersTheSameAsTheJobReadWhole() {
        TransferJob job = job(1L, TransferStatus.PARTIAL, 0);
        job.setObjectsTotal(10);
        job.setObjectsDone(7);
        job.setObjectsFailed(3);
        job.setBytesTotal(1000);
        job.setBytesDone(700);
        job.setServerSideBytes(300);
        job.setErrorText("three failed");
        job.setStartedAt(START.plusSeconds(5));
        job.setFinishedAt(START.plusSeconds(50));
        repository.save(job);

        List<TransferJobSummary> listed = service.list(1L);

        assertThat(listed).hasSize(1).noneMatch(TransferJob.class::isInstance);
        assertThat(TransferDto.from(listed.getFirst())).isEqualTo(TransferDto.from(service.get(1L, job.getId())));
    }

    @Test
    void theListIsNewestFirstAndOnlyTheCallersOwn() {
        TransferJob older = repository.save(job(1L, TransferStatus.RUNNING, 0));
        TransferJob newer = repository.save(job(1L, TransferStatus.SUCCEEDED, 1));
        repository.save(job(2L, TransferStatus.RUNNING, 2));

        assertThat(service.list(1L))
                .extracting(TransferJobSummary::getId)
                .containsExactly(newer.getId(), older.getId());
    }

    @Test
    void theOldestJobIsStillListedWhileItRunsHoweverManyCameAfterIt() {
        TransferJob running = repository.save(job(1L, TransferStatus.RUNNING, 0));
        TransferJob oldestFinished = repository.save(job(1L, TransferStatus.SUCCEEDED, 1));
        List<TransferJob> later = new ArrayList<>();
        IntStream.range(0, TransferService.MAX_LISTED_JOBS)
                .forEach(i -> later.add(job(1L, i % 2 == 0 ? TransferStatus.QUEUED : TransferStatus.SUCCEEDED, 2 + i)));
        repository.saveAll(later);

        List<UUID> listed =
                service.list(1L).stream().map(TransferJobSummary::getId).toList();

        assertThat(listed).hasSize(TransferService.MAX_LISTED_JOBS).doesNotContain(oldestFinished.getId());
        assertThat(listed.getLast()).isEqualTo(running.getId());
    }
}
