package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.RecordingSources;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

class ArchiveWorkerTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID RULE = UUID.fromString("99999999-2222-3333-4444-555555555555");

    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final ArchiveRunner runner = mock(ArchiveRunner.class);
    private final RecordingSources sources = mock(RecordingSources.class);
    private final ArchiveWorker worker = new ArchiveWorker(
            rules,
            runner,
            sources,
            new FeatureSwitches(true, true, true, false, false, true, true, true),
            mock(PlatformTransactionManager.class),
            Clock.fixed(NOW, ZoneOffset.UTC));
    private ArchiveRule rule;

    @BeforeEach
    void setUp() {
        rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setIntervalHours(6);
        rule.setNextRunAt(NOW.minusSeconds(60));
        when(sources.configuredProviders(any())).thenReturn(List.of("zoom"));
        when(sources.companyProviders(List.of("zoom"))).thenReturn(List.of("zoom"));
        when(rules.claimCandidates(
                        eq(NOW),
                        eq(NOW.minus(ArchiveWorker.STALE_CLAIM)),
                        eq(List.of("zoom")),
                        eq(List.of("zoom")),
                        any()))
                .thenReturn(List.of(rule));
        when(rules.save(any())).thenAnswer(call -> call.getArgument(0));
        when(rules.findById(RULE)).thenReturn(Optional.of(rule));
    }

    @Test
    void aWorkerConfiguredForNoProviderClaimsNothing() {
        when(sources.configuredProviders(any())).thenReturn(List.of());

        assertThat(worker.claim()).isEmpty();
        verify(rules, never()).claimCandidates(any(), any(), any(), any(), any());
    }

    @Test
    void aClaimMarksTheRuleRunningForThisWorker() {
        ArchiveRule claimed = worker.claim().orElseThrow();

        assertThat(claimed.getLastRunStatus()).isEqualTo("RUNNING");
        assertThat(claimed.getClaimedBy()).isNotBlank();
        assertThat(claimed.getClaimedAt()).isEqualTo(NOW);
    }

    @Test
    void aCleanRunMovesTheWatermarkAndSchedulesTheNextByTheInterval() {
        ArchiveRule claimed = worker.claim().orElseThrow();
        when(runner.run(any(), any())).thenReturn(new ArchiveRunner.Result(3, 0, 0, true, null));

        worker.runOne(claimed);

        assertThat(rule.getLastRunStatus()).isEqualTo("OK");
        assertThat(rule.getLastRunAt()).isEqualTo(NOW);
        assertThat(rule.getWatermark()).isEqualTo(LocalDate.parse("2026-10-31"));
        assertThat(rule.getNextRunAt()).isEqualTo(NOW.plusSeconds(6 * 3600));
        assertThat(rule.getClaimedBy()).isNull();
    }

    @Test
    void aRunMissingAUserIsPartialSaysWhoAndStillMovesTheWatermark() {
        rule.setWatermark(LocalDate.parse("2026-10-01"));
        ArchiveRule claimed = worker.claim().orElseThrow();
        when(runner.run(any(), any()))
                .thenReturn(new ArchiveRunner.Result(
                        0, 0, 0, true, "Zoom no longer has ann@corp.test: remove them from the rule", true));

        worker.runOne(claimed);

        assertThat(rule.getLastRunStatus()).isEqualTo("PARTIAL");
        assertThat(rule.getLastError()).contains("ann@corp.test");
        assertThat(rule.getWatermark()).isEqualTo(LocalDate.parse("2026-10-31"));
    }

    @Test
    void aFailedRunKeepsTheWatermarkAndSaysWhy() {
        rule.setWatermark(LocalDate.parse("2026-10-01"));
        ArchiveRule claimed = worker.claim().orElseThrow();
        when(runner.run(any(), any()))
                .thenReturn(new ArchiveRunner.Result(0, 0, 0, false, "Zoom needs you to sign in again"));

        worker.runOne(claimed);

        assertThat(rule.getLastRunStatus()).isEqualTo("FAILED");
        assertThat(rule.getLastError()).contains("sign in again");
        assertThat(rule.getWatermark()).isEqualTo(LocalDate.parse("2026-10-01"));
    }

    @Test
    void aRunNowPressedDuringTheRunIsKept() {
        ArchiveRule claimed = worker.claim().orElseThrow();
        Instant claimedAt = claimed.getClaimedAt();
        when(runner.run(any(), any())).thenAnswer(call -> {
            rule.setNextRunAt(claimedAt.plusSeconds(1));
            return new ArchiveRunner.Result(1, 0, 0, true, null);
        });

        worker.runOne(claimed);

        assertThat(rule.getNextRunAt()).isEqualTo(claimedAt.plusSeconds(1));
    }

    @Test
    void nothingDueIsNoClaim() {
        when(rules.claimCandidates(any(), any(), any(), any(), any())).thenReturn(List.of());

        assertThat(worker.claim()).isEmpty();
    }
}
