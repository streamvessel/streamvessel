package com.streamvessel.be.webhook.check;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.webhook.check.FolderCheckRunner.CheckResult;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class FolderCheckLoopTest {

    private static final Instant NOW = Instant.parse("2026-06-01T10:00:00Z");

    private final WatchedFolderRepository watchedFolders = mock(WatchedFolderRepository.class);
    private final FolderCheckRunner folderCheckRunner = mock(FolderCheckRunner.class);
    private final FolderCheckLoop folderCheckLoop = loopWithTwoSlots();

    @AfterEach
    void stop() {
        folderCheckLoop.stop();
    }

    @Test
    void aPollRunsEveryCheckItTakesUpToTheFreeSlots() {
        WatchedFolder first = mock(WatchedFolder.class);
        WatchedFolder second = mock(WatchedFolder.class);
        when(watchedFolders.takeDueChecks(anyInt(), eq(NOW)))
                .thenReturn(List.of(first, second))
                .thenReturn(List.of());

        folderCheckLoop.poll();

        verify(folderCheckRunner, timeout(5_000)).run(first);
        verify(folderCheckRunner, timeout(5_000)).run(second);
        // Finished checks take again once both slots are free, so the first take is not the only one.
        verify(watchedFolders, atLeastOnce()).takeDueChecks(2, NOW);
    }

    @Test
    void aFinishedCheckTakesTheNextDueOneWithoutWaitingForAPoll() {
        WatchedFolder first = mock(WatchedFolder.class);
        WatchedFolder next = mock(WatchedFolder.class);
        when(watchedFolders.takeDueChecks(anyInt(), eq(NOW)))
                .thenReturn(List.of(first))
                .thenReturn(List.of(next))
                .thenReturn(List.of());

        folderCheckLoop.poll();

        verify(folderCheckRunner, timeout(5_000)).run(next);
    }

    @Test
    void aCheckThatThrowsStillFreesItsSlot() {
        WatchedFolder failing = mock(WatchedFolder.class);
        WatchedFolder next = mock(WatchedFolder.class);
        when(folderCheckRunner.run(failing)).thenThrow(new IllegalStateException("bug"));
        when(watchedFolders.takeDueChecks(anyInt(), eq(NOW)))
                .thenReturn(List.of(failing))
                .thenReturn(List.of(next))
                .thenReturn(List.of());

        folderCheckLoop.poll();

        // The failed check's slot is free again: with only it held, two slots are offered.
        verify(watchedFolders, timeout(5_000).atLeast(2)).takeDueChecks(2, NOW);
    }

    @Test
    void aFailedTakeGivesItsSlotsBack() {
        when(watchedFolders.takeDueChecks(anyInt(), any()))
                .thenThrow(new IllegalStateException("database down"))
                .thenReturn(List.of());

        folderCheckLoop.poll();
        folderCheckLoop.poll();

        verify(watchedFolders, times(2)).takeDueChecks(2, NOW);
    }

    @Test
    void aBusyLoopTakesNothingUntilASlotFrees() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        WatchedFolder slow = mock(WatchedFolder.class);
        WatchedFolder slower = mock(WatchedFolder.class);
        when(folderCheckRunner.run(any())).thenAnswer(call -> {
            release.await(10, TimeUnit.SECONDS);
            return CheckResult.NEW_FILES_SAVED;
        });
        when(watchedFolders.takeDueChecks(anyInt(), eq(NOW)))
                .thenReturn(List.of(slow, slower))
                .thenReturn(List.of());

        try {
            folderCheckLoop.poll();
            folderCheckLoop.poll();

            verify(watchedFolders).takeDueChecks(anyInt(), any());
        } finally {
            release.countDown();
        }
    }

    private FolderCheckLoop loopWithTwoSlots() {
        FolderCheckProperties properties = new FolderCheckProperties();
        properties.setMaxConcurrent(2);
        return new FolderCheckLoop(
                watchedFolders,
                folderCheckRunner,
                properties,
                new SimpleMeterRegistry(),
                Clock.fixed(NOW, ZoneOffset.UTC));
    }
}
