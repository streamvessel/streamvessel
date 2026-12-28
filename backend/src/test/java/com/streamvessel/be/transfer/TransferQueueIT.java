package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.integration.AbstractPostgresIT;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
// max-concurrent-jobs must be >= the 4 racing threads below: at 1, the semaphore itself
// serializes every call into claim(), so the four one-shot pollForWork() calls can starve
// each other out and leave a job QUEUED even when claim() is correctly transactional.
@TestPropertySource(
        properties = {
            "transfer.worker.enabled=true",
            "transfer.worker.poll-interval=1h",
            "transfer.worker.max-concurrent-jobs=4"
        })
class TransferQueueIT extends AbstractPostgresIT {

    @Autowired
    private TransferJobRepository repository;

    @Autowired
    private TransferJobObjectUploadRepository uploadRepository;

    @Autowired
    private TransferJobObjectRepository objectRepository;

    @Autowired
    private TransferWorker worker;

    @Autowired
    private TransferProperties properties;

    @Autowired
    private TransactionTemplate transactions;

    @MockitoBean
    private TransferRunner runner;

    @BeforeEach
    void clear() {
        repository.deleteAll();
        when(runner.run(any())).thenAnswer(call -> call.getArgument(0));
    }

    /** Its worker stopped reporting an hour ago. */
    private TransferJob runningOnADeadWorker(int attempt) {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("gone");
        job.setAttempt(attempt);
        job.setHeartbeatAt(Instant.now().minusSeconds(3600));
        return repository.save(job);
    }

    private TransferJob queued() {
        TransferJob job = new TransferJob();
        job.setUserId(1L);
        job.setSourceConnectionId(UUID.randomUUID());
        job.setSourceBucket("src");
        job.setSourcePrefix("a/");
        job.setDestinationConnectionId(UUID.randomUUID());
        job.setDestinationBucket("dst");
        job.setDestinationPrefix("b/");
        job.setMode(TransferMode.COPY);
        job.setCreatedAt(Instant.now());
        return repository.save(job);
    }

    /**
     * Draining the queue is not enough to prove no job was claimed twice: with job count, thread
     * count and slot count all four, a double-claim that eats one job while sweeping the rest still
     * leaves nothing QUEUED. Capturing which job each completed run actually carried, and requiring
     * all four ids to be distinct, is what a double-claim cannot survive.
     */
    @Test
    void fourThreadsPollingAtOnceLeaveNoJobClaimedTwice() throws Exception {
        List<UUID> queuedIds = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            queuedIds.add(queued().getId());
        }
        CountDownLatch start = new CountDownLatch(1);
        List<Future<?>> polls = new ArrayList<>();

        try (ExecutorService threads = Executors.newFixedThreadPool(4)) {
            for (int i = 0; i < 4; i++) {
                polls.add(threads.submit(() -> {
                    start.await();
                    worker.pollForWork();
                    return null;
                }));
            }
            start.countDown();
            for (Future<?> poll : polls) {
                poll.get(30, TimeUnit.SECONDS);
            }
        }

        ArgumentCaptor<TransferJob> claimedJobs = ArgumentCaptor.forClass(TransferJob.class);
        verify(runner, timeout(5000).times(4)).run(claimedJobs.capture());
        assertThat(claimedJobs.getAllValues().stream()
                        .map(TransferJob::getId)
                        .distinct()
                        .toList())
                .containsExactlyInAnyOrderElementsOf(queuedIds);

        List<TransferJob> all = repository.findAll();
        assertThat(all).hasSize(4);
        assertThat(all).noneMatch(job -> job.getStatus() == TransferStatus.QUEUED);
    }

    /**
     * claim() runs inside pollForWork()'s own permit-guarded loop, not inside a try scoped to just
     * submit(): a transient failure there must still give the permit back, or a run of DB blips
     * quietly bleeds every slot until the worker never claims anything again.
     *
     * <p>{@code flaky} is a {@link TransferWorker} this test constructs itself, sharing the
     * class-level {@code @MockitoBean runner} with every other test. Its second {@code pollForWork()}
     * call submits {@code runner.run(job)} to {@code flaky}'s own executor asynchronously; without the
     * {@code verify(..., timeout(...))} below, this method could return before that submitted task
     * even starts. Spring resets {@code runner}'s recorded interactions right after this method
     * returns ({@code @MockitoBean}'s default {@code MockReset.AFTER}), so a submission still in
     * flight at that point does not vanish - it fires moments later and is then indistinguishable from
     * an invocation belonging to whichever test happens to run next, including one that verifies an
     * exact call count on the same mock. {@code stopAcceptingWork()} additionally shuts {@code flaky}
     * down so this test leaves no executor running past its own lifetime.
     */
    @Test
    void aFailedClaimReleasesItsPermitSoTheNextPollStillClaims() {
        TransferJob job = queued();

        TransferJobRepository throwsOnce =
                Mockito.mock(TransferJobRepository.class, AdditionalAnswers.delegatesTo(repository));
        AtomicBoolean thrown = new AtomicBoolean(false);
        Mockito.doAnswer(invocation -> {
                    if (thrown.compareAndSet(false, true)) {
                        throw new DataAccessResourceFailureException("db blip");
                    }
                    return repository.claimCandidates(invocation.getArgument(0));
                })
                .when(throwsOnce)
                .claimCandidates(Mockito.any());

        TransferProperties oneSlot = new TransferProperties();
        oneSlot.setMaxConcurrentJobs(1);
        TransferWorker flaky = new TransferWorker(throwsOnce, uploadRepository, runner, oneSlot, transactions);
        flaky.sizeThePool();

        try {
            assertThatThrownBy(flaky::pollForWork).isInstanceOf(RuntimeException.class);
            flaky.pollForWork();

            assertThat(repository.findById(job.getId()).orElseThrow().getStatus())
                    .isEqualTo(TransferStatus.RUNNING);
            verify(runner, timeout(5000)).run(argThat(claimed -> claimed.getId().equals(job.getId())));
        } finally {
            flaky.stopAcceptingWork();
        }
    }

    @Test
    void aJobWhoseWorkerWentSilentGoesBackOnTheQueueWithItsAttemptRaised() {
        TransferJob job = runningOnADeadWorker(0);

        worker.requeueStale();

        TransferJob reaped = repository.findById(job.getId()).orElseThrow();
        assertThat(reaped.getStatus()).isEqualTo(TransferStatus.QUEUED);
        assertThat(reaped.getAttempt()).isEqualTo(1);
        assertThat(reaped.getWorkerId()).isNull();
        // Not terminal - a new attempt will run this job and may still resume its checkpoints.
        // Scoped to this job: another test's cleanup still in flight lands on the shared mock.
        verify(runner, never())
                .abandonOpenUploads(argThat(abandoned -> abandoned.getId().equals(job.getId())));
    }

    @Test
    void aJobWhoseWorkerDiedOnItsLastAttemptIsFailedWithAReasonAndItsUploadsAbandoned() {
        TransferJob job = runningOnADeadWorker(properties.getMaxAttempts() - 1);

        worker.requeueStale();

        TransferJob failed = repository.findById(job.getId()).orElseThrow();
        assertThat(failed.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(failed.getFinishedAt()).isNotNull();
        assertThat(failed.getErrorText())
                .contains("interrupted " + properties.getMaxAttempts() + " times")
                .contains("Start a new transfer");
        verify(runner, timeout(2000))
                .abandonOpenUploads(argThat(abandoned -> abandoned.getId().equals(job.getId())));
    }

    /** The row may be from any attempt: the job's own counters start over with each one. */
    @Test
    void aJobGivenUpAfterTransferringAnObjectIsPartial() {
        TransferJob job = onItsLastAttemptWithAnObject(TransferObjectOutcome.SUCCEEDED);

        worker.requeueStale();

        TransferJob partial = repository.findById(job.getId()).orElseThrow();
        assertThat(partial.getStatus()).isEqualTo(TransferStatus.PARTIAL);
        assertThat(partial.getErrorText()).contains("Files already transferred stay");
    }

    @Test
    void aJobGivenUpWithOnlyFailedObjectsIsFailed() {
        TransferJob job = onItsLastAttemptWithAnObject(TransferObjectOutcome.FAILED);

        worker.requeueStale();

        assertThat(repository.findById(job.getId()).orElseThrow().getStatus()).isEqualTo(TransferStatus.FAILED);
    }

    private TransferJob onItsLastAttemptWithAnObject(TransferObjectOutcome outcome) {
        TransferJob job = runningOnADeadWorker(properties.getMaxAttempts() - 1);

        TransferJobObject object = new TransferJobObject();
        object.setJobId(job.getId());
        object.setSourceKey("in/a.txt");
        object.setDestinationKey("out/a.txt");
        object.setOutcome(outcome);
        object.setFinishedAt(Instant.now());
        objectRepository.save(object);
        return job;
    }

    @Test
    void aJobWithOneAttemptLeftIsStillRequeued() {
        TransferJob job = runningOnADeadWorker(properties.getMaxAttempts() - 2);

        worker.requeueStale();

        assertThat(repository.findById(job.getId()).orElseThrow().getStatus()).isEqualTo(TransferStatus.QUEUED);
    }

    /** The two guards of a requeue: a heartbeat or a cancel that lands first must win here too. */
    @Test
    void giveUpIfUnchangedLeavesAJobThatMovedSinceItWasRead() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        job.setHeartbeatAt(Instant.now());
        repository.save(job);
        Instant stale = Instant.now().minusSeconds(3600);
        assertThat(repository.giveUpIfUnchanged(job.getId(), stale, "gave up", Instant.now()))
                .isZero();

        repository.cancelIfRunning(job.getId());
        Instant current = repository.findById(job.getId()).orElseThrow().getHeartbeatAt();
        assertThat(repository.giveUpIfUnchanged(job.getId(), current, "gave up", Instant.now()))
                .isZero();
    }

    @Test
    void aCancellingJobWhoseWorkerDiedIsCancelledRatherThanResumed() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.CANCELLING);
        job.setWorkerId("gone");
        job.setHeartbeatAt(Instant.now().minusSeconds(3600));
        repository.save(job);

        worker.requeueStale();

        TransferJob reaped = repository.findById(job.getId()).orElseThrow();
        assertThat(reaped.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        assertThat(reaped.getFinishedAt()).isNotNull();
        // Wait out the abandon call reaping submitted to the cleanup executor, or it fires after
        // the mock is reset and is recorded against the next test (see the note on flaky, above).
        verify(runner, timeout(2000))
                .abandonOpenUploads(argThat(abandoned -> abandoned.getId().equals(job.getId())));
    }

    /**
     * TransferRunner#finalise never runs for this path — the worker that was running the job
     * stopped reporting rather than calling it itself — so the reaper settling it to CANCELLED is
     * the one place left that can still abort whatever multipart uploads that job's checkpoints
     * name; without this, they would leak forever, since nothing else will ever look at this job
     * again.
     */
    @Test
    void aCancellingJobWhoseWorkerDiedHasItsOpenUploadsAbandoned() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.CANCELLING);
        job.setWorkerId("gone");
        job.setHeartbeatAt(Instant.now().minusSeconds(3600));
        repository.save(job);

        worker.requeueStale();

        // The abandon call runs off requeueStale's own thread now too, the same reason the terminal
        // sweep does - a bare verify would race that dispatch.
        verify(runner, timeout(2000))
                .abandonOpenUploads(argThat(abandoned -> abandoned.getId().equals(job.getId())));
    }

    @Test
    void aTerminalJobStillHoldingCheckpointsIsSweptEvenThoughNoWorkerEverFinalisedIt() {
        // Cancelling a queued job is settled by the control plane, which has no gateway to abort
        // anything with, and a terminal job is never claimed again - so the sweep is the only thing
        // that will ever come back for these parts.
        TransferJob job = queued();
        job.setStatus(TransferStatus.CANCELLED);
        repository.save(job);
        uploadRepository.save(checkpointFor(job.getId(), "a/left-open.bin", "u-open"));

        worker.abandonUploadsOfTerminalJobs();

        // The sweep's own body runs off this call's thread (finding 1), so this must wait for it
        // rather than asserting the moment the scheduled method itself returns.
        verify(runner, timeout(2000))
                .abandonOpenUploads(argThat(swept -> swept.getId().equals(job.getId())));
    }

    @Test
    void aRunningJobsCheckpointsAreLeftAloneByTheSweep() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        job.setHeartbeatAt(Instant.now());
        repository.save(job);
        uploadRepository.save(checkpointFor(job.getId(), "a/in-flight.bin", "u-live"));

        worker.abandonUploadsOfTerminalJobs();

        // Still being worked on: aborting its upload would destroy a transfer in progress. A bare
        // never() would race the sweep's own async dispatch (finding 1) and could pass only because
        // it had not run yet; after() waits first, so a wrongly-swept upload is actually caught.
        verify(runner, after(500).never())
                .abandonOpenUploads(argThat(swept -> swept.getId().equals(job.getId())));
    }

    private static TransferJobObjectUpload checkpointFor(UUID jobId, String sourceKey, String uploadId) {
        TransferJobObjectUpload row = new TransferJobObjectUpload();
        row.setJobId(jobId);
        row.setSourceKey(sourceKey);
        row.setDestinationKey("b/" + sourceKey.substring(sourceKey.indexOf('/') + 1));
        row.setUploadId(uploadId);
        row.setPartSize(16L * 1024 * 1024);
        row.setExpectedEtag("\"e\"");
        row.setAttributes("{}");
        row.setParts("[]");
        row.setUpdatedAt(Instant.now());
        return row;
    }

    @Test
    void aJobStillReportingIsLeftAlone() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        job.setHeartbeatAt(Instant.now());
        repository.save(job);

        worker.requeueStale();

        assertThat(repository.findById(job.getId()).orElseThrow().getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    /**
     * findStale reads a stale snapshot; if a live worker's own heartbeat commits before the reaper's
     * write, that write must lose. Injecting the write inside the mocked call, the instant before the
     * real conditional update runs, proves the guard is in the update's WHERE clause rather than
     * something that merely happens not to have raced yet.
     */
    @Test
    void aRowWhoseHeartbeatMovedBetweenReadAndWriteIsNotReaped() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        job.setHeartbeatAt(Instant.now().minusSeconds(3600));
        repository.save(job);

        TransferJobRepository racy =
                Mockito.mock(TransferJobRepository.class, AdditionalAnswers.delegatesTo(repository));
        Mockito.doAnswer(invocation -> {
                    repository.recordProgress(
                            job.getId(), job.getWorkerId(), job.getAttempt(), 0, 0, 0, 0, Instant.now());
                    return repository.requeueIfUnchanged(
                            invocation.getArgument(0), invocation.getArgument(1), invocation.getArgument(2));
                })
                .when(racy)
                .requeueIfUnchanged(Mockito.eq(job.getId()), Mockito.any(), Mockito.any());

        TransferWorker reaper = new TransferWorker(racy, uploadRepository, runner, properties, transactions);
        reaper.requeueStale();
        reaper.stopAcceptingWork();

        assertThat(repository.findById(job.getId()).orElseThrow().getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    /**
     * Cancelling does not touch {@code heartbeatAt}, so the reaper's heartbeat guard alone cannot see a
     * cancel that lands between its read and its write. Injecting the cancel inside the mocked call, the
     * instant before the real conditional update runs, proves the status guard is what stops the reaper
     * from silently undoing it - the heartbeat match alone would still succeed.
     */
    @Test
    void aJobCancelledBetweenTheReapersReadAndWriteIsNotRequeued() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        job.setHeartbeatAt(Instant.now().minusSeconds(3600));
        repository.save(job);

        TransferJobRepository racy =
                Mockito.mock(TransferJobRepository.class, AdditionalAnswers.delegatesTo(repository));
        Mockito.doAnswer(invocation -> {
                    repository.cancelIfRunning(job.getId());
                    return repository.requeueIfUnchanged(
                            invocation.getArgument(0), invocation.getArgument(1), invocation.getArgument(2));
                })
                .when(racy)
                .requeueIfUnchanged(Mockito.eq(job.getId()), Mockito.any(), Mockito.any());

        TransferWorker reaper = new TransferWorker(racy, uploadRepository, runner, properties, transactions);
        reaper.requeueStale();
        reaper.stopAcceptingWork();

        TransferJob afterReaper = repository.findById(job.getId()).orElseThrow();
        assertThat(afterReaper.getStatus()).isEqualTo(TransferStatus.CANCELLING);
        assertThat(afterReaper.getAttempt()).isZero();
        assertThat(afterReaper.getWorkerId()).isEqualTo("alive");
    }

    /**
     * Direct proof of the other half of the same fix: a heartbeat match alone is not enough once the
     * job has left CANCELLING for any reason.
     */
    @Test
    void cancelIfUnchangedDoesNotOverwriteAJobThatIsNoLongerCancelling() {
        TransferJob job = queued();
        job.setStatus(TransferStatus.RUNNING);
        job.setWorkerId("alive");
        Instant heartbeat = Instant.now().minusSeconds(3600);
        job.setHeartbeatAt(heartbeat);
        repository.save(job);

        int updated = repository.cancelIfUnchanged(job.getId(), heartbeat, Instant.now());

        assertThat(updated).isZero();
        assertThat(repository.findById(job.getId()).orElseThrow().getStatus()).isEqualTo(TransferStatus.RUNNING);
    }
}
