package com.streamvessel.be.transfer;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Claims queued jobs and runs them. Absent from the control-plane app entirely: the property is off
 * by default, so only a process started with the worker profile ever moves bytes.
 */
@Component
@ConditionalOnProperty(prefix = "transfer.worker", name = "enabled", havingValue = "true")
@RequiredArgsConstructor
@Slf4j
public class TransferWorker {

    /** How long shutdown waits for in-flight jobs before abandoning them to the reaper. */
    private static final long SHUTDOWN_GRACE_SECONDS = 30;

    /** Shown to the user as the transfer's error. */
    private static final String GAVE_UP = "The transfer was interrupted %d times before it could finish, so it was "
            + "stopped. Files already transferred stay at the destination. Start a new transfer for the rest.";

    private final TransferJobRepository repository;
    private final TransferJobObjectUploadRepository uploads;
    private final TransferRunner runner;
    private final TransferProperties properties;
    private final TransactionTemplate transactions;

    private final String workerId = UUID.randomUUID().toString();
    private final ExecutorService jobs = Executors.newVirtualThreadPerTaskExecutor();
    /**
     * Runs provider aborts off the shared {@code @Scheduled} thread; see {@link
     * #abandonUploadsOfTerminalJobs}.
     */
    private final ExecutorService cleanup = Executors.newVirtualThreadPerTaskExecutor();

    private final AtomicBoolean sweeping = new AtomicBoolean();
    private Semaphore slots;

    @PostConstruct
    void sizeThePool() {
        slots = new Semaphore(properties.getMaxConcurrentJobs());
        log.info("Transfer worker {} started, {} concurrent jobs", workerId, properties.getMaxConcurrentJobs());
    }

    @PreDestroy
    void stopAcceptingWork() {
        jobs.shutdown();
        cleanup.shutdown();
        try {
            boolean jobsFinished = jobs.awaitTermination(SHUTDOWN_GRACE_SECONDS, TimeUnit.SECONDS);
            log.info(
                    "Transfer worker {} shut down, in-flight jobs {}",
                    workerId,
                    jobsFinished ? "finished" : "abandoned to the reaper");
            // Worth the wait: cleanup still uses the repository, which closes next.
            boolean cleanupFinished = cleanup.awaitTermination(SHUTDOWN_GRACE_SECONDS, TimeUnit.SECONDS);
            if (!cleanupFinished) {
                log.warn("Transfer worker {} shut down with cleanup work still in flight", workerId);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            log.warn("Transfer worker {} interrupted while waiting for in-flight jobs", workerId);
        }
    }

    @Scheduled(fixedDelayString = "${transfer.worker.poll-interval}")
    public void pollForWork() {
        while (slots.tryAcquire()) {
            try {
                Optional<TransferJob> claimed = claim();
                if (claimed.isEmpty()) {
                    slots.release();
                    return;
                }
                jobs.submit(() -> {
                    TransferJob job = claimed.get();
                    try {
                        runner.run(job);
                    } catch (RuntimeException failure) {
                        log.error("Transfer {} escaped the runner", job.getId(), failure);
                    } finally {
                        slots.release();
                    }
                });
            } catch (RuntimeException failure) {
                // claim() can throw too, and then no job exists that would release the permit.
                slots.release();
                throw failure;
            }
        }
    }

    /**
     * Select and mark in one committed transaction, so the row lock covers both and is gone before
     * the transfer starts.
     */
    private Optional<TransferJob> claim() {
        return Optional.ofNullable(transactions.execute(status -> {
            List<TransferJob> candidates = repository.claimCandidates(PageRequest.of(0, 1));
            if (candidates.isEmpty()) {
                return null;
            }
            TransferJob job = candidates.getFirst();
            job.setStatus(TransferStatus.RUNNING);
            job.setWorkerId(workerId);
            if (job.getStartedAt() == null) {
                job.setStartedAt(Instant.now());
            }
            job.setHeartbeatAt(Instant.now());
            return repository.save(job);
        }));
    }

    /** Jobs swept per poll: a bound so one poll cannot spend its time aborting instead of claiming. */
    private static final int TERMINAL_SWEEP_LIMIT = 20;

    /**
     * A job whose worker stopped reporting goes back on the queue with its attempt count raised; the
     * next run skips objects already at the destination. One whose cancellation was in flight when
     * the worker died is finished as cancelled instead — requeueing it would silently un-cancel it. One
     * that has used its last attempt is given up. Every one of these writes is conditioned on
     * {@code heartbeatAt} still matching what was just read here, never a plain {@code save} of this
     * loop's in-memory copy: a live worker's own heartbeat landing in the gap between that read and
     * this write must win, not be overwritten by a reaper acting on a snapshot that is already stale.
     */
    @Scheduled(fixedDelayString = "${transfer.worker.poll-interval}")
    public void requeueStale() {
        Instant cutoff = Instant.now().minus(properties.getHeartbeatTimeout());
        for (TransferJob job : repository.findStale(cutoff)) {
            Instant now = Instant.now();
            if (job.getStatus() == TransferStatus.CANCELLING) {
                if (repository.cancelIfUnchanged(job.getId(), job.getHeartbeatAt(), now) > 0) {
                    log.warn(
                            "Finishing transfer {} as cancelled, worker {} stopped reporting",
                            job.getId(),
                            job.getWorkerId());
                    abandonUploadsOfEndedJob(job);
                }
            } else if (job.getAttempt() + 1 >= properties.getMaxAttempts()) {
                String reason = GAVE_UP.formatted(properties.getMaxAttempts());
                if (repository.giveUpIfUnchanged(job.getId(), job.getHeartbeatAt(), reason, now) > 0) {
                    log.error(
                            "Giving up transfer {} after {} attempts, worker {} stopped reporting",
                            job.getId(),
                            properties.getMaxAttempts(),
                            job.getWorkerId());
                    abandonUploadsOfEndedJob(job);
                }
            } else {
                if (repository.requeueIfUnchanged(job.getId(), job.getHeartbeatAt(), now) > 0) {
                    log.warn("Requeueing transfer {}, worker {} stopped reporting", job.getId(), job.getWorkerId());
                }
            }
        }
    }

    /**
     * For a job the reaper ended itself, which {@code TransferRunner#finalise} never sees. Runs on
     * {@link #cleanup}, because aborting uploads on this thread would hold up claiming.
     */
    private void abandonUploadsOfEndedJob(TransferJob job) {
        submitToCleanup(() -> runner.abandonOpenUploads(job));
    }

    /** {@code cleanup} refuses work once shut down. The terminal sweep picks the job up later. */
    private void submitToCleanup(Runnable task) {
        try {
            cleanup.submit(task);
        } catch (RuntimeException rejected) {
            log.warn("Transfer worker {} could not schedule cleanup work; worker is shutting down", workerId);
        }
    }

    /**
     * Aborts uploads left by jobs that turned terminal where no gateway was at hand, such as one
     * cancelled while queued. Nothing claims a terminal job again, so their parts would be billed
     * until removed by hand.
     *
     * Runs on {@link #cleanup}, because every {@code @Scheduled} method here shares one thread and
     * a slow provider would stop this worker from claiming jobs. {@code sweeping} skips a tick
     * while the last one still runs.
     */
    @Scheduled(fixedDelayString = "${transfer.worker.poll-interval}")
    public void abandonUploadsOfTerminalJobs() {
        if (!sweeping.compareAndSet(false, true)) {
            return;
        }
        try {
            cleanup.submit(() -> {
                try {
                    List<TransferStatus> terminal = Arrays.stream(TransferStatus.values())
                            .filter(TransferStatus::isTerminal)
                            .toList();
                    List<UUID> jobIds =
                            uploads.findJobIdsOfTerminalJobs(terminal, PageRequest.of(0, TERMINAL_SWEEP_LIMIT));
                    for (UUID jobId : jobIds) {
                        repository.findById(jobId).ifPresent(runner::abandonOpenUploads);
                    }
                } catch (RuntimeException failure) {
                    log.warn("Transfer worker {} terminal upload sweep failed", workerId, failure);
                } finally {
                    sweeping.set(false);
                }
            });
        } catch (RuntimeException rejected) {
            // submit() refused the task, so the task cannot clear the flag.
            sweeping.set(false);
            log.warn(
                    "Transfer worker {} could not schedule the terminal upload sweep; worker is shutting down",
                    workerId);
        }
    }
}
