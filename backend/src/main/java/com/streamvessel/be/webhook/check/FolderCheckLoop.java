package com.streamvessel.be.webhook.check;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * A second worker instance is safe: taking due checks skips rows another worker has locked and
 * marks them taken, so others leave them alone, and a save goes ahead only if nothing changed the
 * automation meanwhile. A worker that dies mid-check saved nothing; the mark runs out and the check
 * is repeated.
 */
@Slf4j
@Component
@FolderChecksEnabled
class FolderCheckLoop {

    private static final long SHUTDOWN_GRACE_SECONDS = 30;

    private final WatchedFolderRepository watchedFolders;
    private final FolderCheckRunner folderCheckRunner;
    private final Clock clock;
    private final Semaphore checkSlots;
    private final ExecutorService checkThreads = Executors.newVirtualThreadPerTaskExecutor();
    private final String workerId = UUID.randomUUID().toString();
    private final AtomicLong lagSecondsMetric = new AtomicLong();

    FolderCheckLoop(
            WatchedFolderRepository watchedFolders,
            FolderCheckRunner folderCheckRunner,
            FolderCheckProperties properties,
            MeterRegistry meterRegistry,
            Clock clock) {
        this.watchedFolders = watchedFolders;
        this.folderCheckRunner = folderCheckRunner;
        this.clock = clock;
        this.checkSlots = new Semaphore(properties.getMaxConcurrent());
        Gauge.builder("automations.check.lag", lagSecondsMetric, AtomicLong::get)
                .description("Seconds the oldest due folder check has waited")
                .baseUnit("seconds")
                .register(meterRegistry);
        log.info("Folder checks on worker {}, {} at once", workerId, properties.getMaxConcurrent());
    }

    @PreDestroy
    void stop() {
        checkThreads.shutdown();
        try {
            if (!checkThreads.awaitTermination(SHUTDOWN_GRACE_SECONDS, TimeUnit.SECONDS)) {
                log.info("Folder checks on worker {} stopped mid-check; their taken marks run out", workerId);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // The first poll waits one interval too, so nothing is taken while the context is still starting.
    @Scheduled(
            initialDelayString = "${app.automations.check.poll-interval:15s}",
            fixedDelayString = "${app.automations.check.poll-interval:15s}")
    void poll() {
        try {
            startDueChecks();
            updateLag();
        } catch (RuntimeException e) {
            log.warn("Folder check poll on worker {} failed", workerId, e);
        }
    }

    private void startDueChecks() {
        int freeSlots = checkSlots.drainPermits();
        startChecks(takeDueChecks(freeSlots));
    }

    private List<WatchedFolder> takeDueChecks(int freeSlots) {
        if (freeSlots == 0) {
            return List.of();
        }
        List<WatchedFolder> taken;
        try {
            taken = watchedFolders.takeDueChecks(freeSlots, clock.instant());
        } catch (RuntimeException e) {
            checkSlots.release(freeSlots);
            throw e;
        }
        checkSlots.release(freeSlots - taken.size());
        return taken;
    }

    private void startChecks(List<WatchedFolder> taken) {
        for (int started = 0; started < taken.size(); started++) {
            WatchedFolder folder = taken.get(started);
            try {
                checkThreads.submit(() -> runAndFreeSlot(folder));
            } catch (RuntimeException shuttingDown) {
                // Checks not started stay marked as taken until the mark runs out, then are taken again.
                checkSlots.release(taken.size() - started);
                return;
            }
        }
    }

    private void runAndFreeSlot(WatchedFolder folder) {
        try {
            folderCheckRunner.run(folder);
        } catch (RuntimeException e) {
            log.error(
                    "Automation {} check failed unexpectedly; retried when its mark runs out",
                    folder.automationId(),
                    e);
        } finally {
            checkSlots.release();
        }
        // The freed slot takes the next due check now, not at the next poll.
        if (!checkThreads.isShutdown()) {
            try {
                startDueChecks();
            } catch (RuntimeException e) {
                log.warn("Folder checks on worker {} could not take the next check", workerId, e);
            }
        }
    }

    private void updateLag() {
        Instant now = clock.instant();
        Instant oldest = watchedFolders.oldestWaitingSince(now);
        lagSecondsMetric.set(oldest == null ? 0 : Duration.between(oldest, now).toSeconds());
    }
}
