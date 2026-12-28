package com.streamvessel.be.recording.archive;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.RecordingSources;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Claims due archive rules one at a time and runs them. Present only where
 * {@code app.archive.enabled} is true, which is the worker role; {@code app.zoom.archive.enabled},
 * its name before Webex, still counts.
 *
 * The run happens on an executor of its own, never on the {@code @Scheduled} thread, which the
 * transfer worker's polls share: an archive run can take hours, and claiming transfers must not
 * wait for it. A poll while a run is in flight does nothing.
 */
@Slf4j
@Component
@ConditionalOnExpression("${app.archive.enabled:${app.zoom.archive.enabled:false}}")
public class ArchiveWorker {

    /** A claim not renewed for this long (it is renewed per file and per part) belongs to a dead worker. */
    static final Duration STALE_CLAIM = Duration.ofMinutes(30);

    private final ArchiveRuleRepository rules;
    private final ArchiveRunner runner;
    private final RecordingSources sources;
    private final FeatureSwitches features;
    private final TransactionTemplate transactions;
    private final Clock clock;
    private final String workerId = UUID.randomUUID().toString();
    private final ExecutorService runs =
            Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());
    private final AtomicBoolean busy = new AtomicBoolean();

    public ArchiveWorker(
            ArchiveRuleRepository rules,
            ArchiveRunner runner,
            RecordingSources sources,
            FeatureSwitches features,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this.rules = rules;
        this.runner = runner;
        this.sources = sources;
        this.features = features;
        this.transactions = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    @PreDestroy
    void stop() {
        runs.shutdown();
        try {
            if (!runs.awaitTermination(30, TimeUnit.SECONDS)) {
                log.info("Archive worker {} stopped mid-run; the claim goes stale and is retaken", workerId);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Scheduled(fixedDelayString = "${app.archive.poll-interval:${app.zoom.archive.poll-interval:60s}}")
    public void poll() {
        if (!busy.compareAndSet(false, true)) {
            return;
        }
        try {
            runs.submit(() -> {
                try {
                    drain();
                } catch (RuntimeException e) {
                    log.warn("Archive worker {} poll failed", workerId, e);
                } finally {
                    busy.set(false);
                }
            });
        } catch (RuntimeException rejected) {
            busy.set(false);
        }
    }

    /** Runs due rules until none is left, one at a time. */
    void drain() {
        for (Optional<ArchiveRule> claimed = claim(); claimed.isPresent(); claimed = claim()) {
            runOne(claimed.get());
        }
    }

    void runOne(ArchiveRule rule) {
        ArchiveRunner.Result result;
        try {
            result = runner.run(rule, workerId);
        } catch (ArchiveRunner.LostClaimException lost) {
            log.warn("Archive rule {} was taken over by another worker", rule.getId());
            return;
        } catch (RuntimeException e) {
            log.warn("Archive rule {} escaped the runner", rule.getId(), e);
            result = new ArchiveRunner.Result(0, 0, 0, false, "The archive run failed");
        }
        finish(rule.getId(), result, rule.getClaimedAt());
    }

    /** Select and mark in one committed transaction, as the transfer worker claims. */
    Optional<ArchiveRule> claim() {
        // A connector switched off on this server leaves its rules inert: kept, not run, and run
        // again once it is switched back on. So do company connections while those are not offered.
        List<String> providers = sources.configuredProviders(features::connectorOn);
        if (providers.isEmpty()) {
            return Optional.empty();
        }
        List<String> companyProviders = sources.companyProviders(providers);
        return Optional.ofNullable(transactions.execute(status -> {
            Instant now = clock.instant();
            List<ArchiveRule> due = rules.claimCandidates(
                    now, now.minus(STALE_CLAIM), providers, companyProviders, PageRequest.of(0, 1));
            if (due.isEmpty()) {
                return null;
            }
            ArchiveRule rule = due.getFirst();
            rule.setClaimedBy(workerId);
            rule.setClaimedAt(now);
            rule.setLastRunStatus("RUNNING");
            rule.setUpdatedAt(now);
            return rules.save(rule);
        }));
    }

    private void finish(UUID ruleId, ArchiveRunner.Result result, Instant claimedAt) {
        transactions.executeWithoutResult(status -> rules.findById(ruleId).ifPresent(rule -> {
            if (!workerId.equals(rule.getClaimedBy())) {
                return;
            }
            Instant now = clock.instant();
            rule.setClaimedBy(null);
            rule.setClaimedAt(null);
            rule.setLastRunAt(now);
            rule.setLastRunStatus(result.status());
            rule.setLastError(result.error());
            if (result.clean()) {
                rule.setWatermark(LocalDate.now(clock.withZone(ZoneOffset.UTC)));
            }
            // A run-now or a webhook during the run set nextRunAt after the claim; keep that one.
            boolean askedAgain = claimedAt != null
                    && rule.getNextRunAt() != null
                    && rule.getNextRunAt().isAfter(claimedAt);
            if (!askedAgain) {
                rule.setNextRunAt(now.plus(Duration.ofHours(rule.getIntervalHours())));
            }
            rule.setUpdatedAt(now);
            rules.save(rule);
        }));
    }
}
