package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.domain.Pageable;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Finding 1: {@code abandonUploadsOfTerminalJobs} must never block the shared {@code @Scheduled}
 * thread it shares with {@code pollForWork} and {@code requeueStale} — a slow or throttled provider
 * must not be able to stall claiming. These tests exercise the worker directly, off Spring's own
 * scheduler, so the timing assertions are about this class's own dispatch, not Spring's.
 */
class TransferWorkerTest {

    private TransferJobRepository repository;
    private TransferJobObjectUploadRepository uploads;
    private TransferRunner runner;
    private TransferWorker worker;

    @BeforeEach
    void setUp() {
        repository = mock(TransferJobRepository.class);
        uploads = mock(TransferJobObjectUploadRepository.class);
        runner = mock(TransferRunner.class);
        TransferProperties properties = new TransferProperties();
        TransactionTemplate transactions = mock(TransactionTemplate.class);
        worker = new TransferWorker(repository, uploads, runner, properties, transactions);
        worker.sizeThePool();
    }

    @AfterEach
    void tearDown() {
        worker.stopAcceptingWork();
    }

    @Test
    void aSlowAbortDoesNotBlockTheSchedulerFromReturning() throws InterruptedException {
        UUID jobId = UUID.randomUUID();
        TransferJob job = new TransferJob();
        job.setId(jobId);
        when(uploads.findJobIdsOfTerminalJobs(any(), any(Pageable.class))).thenReturn(List.of(jobId));
        when(repository.findById(jobId)).thenReturn(Optional.of(job));
        CountDownLatch sweepStarted = new CountDownLatch(1);
        CountDownLatch releaseSweep = new CountDownLatch(1);
        Mockito.doAnswer(call -> {
                    sweepStarted.countDown();
                    // Stands in for a slow or throttled provider taking its time on a real abort.
                    assertThat(releaseSweep.await(5, TimeUnit.SECONDS))
                            .as("the test itself must release this before it times out")
                            .isTrue();
                    return null;
                })
                .when(runner)
                .abandonOpenUploads(job);

        long start = System.nanoTime();
        worker.abandonUploadsOfTerminalJobs();
        Duration elapsed = Duration.ofNanos(System.nanoTime() - start);

        // The scheduled method itself must return long before the sweep it kicked off does -
        // reverting to running the sweep inline would make this call block for the whole 5 seconds
        // the mock above holds it open, during which pollForWork and requeueStale - sharing the same
        // scheduling thread in production - could not fire either.
        assertThat(elapsed).isLessThan(Duration.ofSeconds(1));
        assertThat(sweepStarted.await(2, TimeUnit.SECONDS))
                .as("the sweep still actually runs, just off the calling thread")
                .isTrue();
        releaseSweep.countDown();
    }

    @Test
    void aSweepAlreadyInFlightIsNotStartedASecondTime() throws InterruptedException {
        when(uploads.findJobIdsOfTerminalJobs(any(), any(Pageable.class))).thenReturn(List.of());
        CountDownLatch firstSweepEntered = new CountDownLatch(1);
        CountDownLatch releaseFirstSweep = new CountDownLatch(1);
        Mockito.doAnswer(call -> {
                    firstSweepEntered.countDown();
                    assertThat(releaseFirstSweep.await(5, TimeUnit.SECONDS)).isTrue();
                    return List.of();
                })
                .when(uploads)
                .findJobIdsOfTerminalJobs(any(), any(Pageable.class));

        worker.abandonUploadsOfTerminalJobs();
        assertThat(firstSweepEntered.await(2, TimeUnit.SECONDS)).isTrue();
        // A second tick firing while the first sweep is still in flight must not start a concurrent
        // second one - a permanently slow provider would otherwise let sweeps pile up without bound.
        worker.abandonUploadsOfTerminalJobs();

        // timeout(...).times(1) would pass here even with the guard removed: it returns the moment
        // it observes the count reach 1, without waiting to see whether a second, concurrently
        // dispatched call raises it further a few milliseconds later - and without the guard, a
        // second submission races the first's own release below closely enough that this window is
        // real, not theoretical. after(...) waits out the whole window before checking once, so a
        // second invocation sitting on the same latch is actually caught.
        verify(uploads, Mockito.after(500).times(1)).findJobIdsOfTerminalJobs(any(), any(Pageable.class));
        releaseFirstSweep.countDown();
    }

    @Test
    void aFinishedSweepAllowsTheNextTickToRunAgain() {
        when(uploads.findJobIdsOfTerminalJobs(any(), any(Pageable.class))).thenReturn(List.of());

        worker.abandonUploadsOfTerminalJobs();
        verify(uploads, Mockito.timeout(2000).times(1)).findJobIdsOfTerminalJobs(any(), any(Pageable.class));

        worker.abandonUploadsOfTerminalJobs();
        verify(uploads, Mockito.timeout(2000).times(2)).findJobIdsOfTerminalJobs(any(), any(Pageable.class));
    }
}
