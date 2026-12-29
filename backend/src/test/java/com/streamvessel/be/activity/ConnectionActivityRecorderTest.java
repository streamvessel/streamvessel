package com.streamvessel.be.activity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.HistoryAccess;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.server.ResponseStatusException;

class ConnectionActivityRecorderTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final Instant NOW = Instant.parse("2026-12-27T10:00:00Z");
    private static final Instant WRITTEN = Instant.parse("2026-12-20T08:00:00Z");
    private static final ConnectionActor RECIPIENT =
            new ConnectionActor(CONNECTION, 1L, 2L, ActorKind.RECIPIENT, ActivityChannel.WEB, null, null);

    private final ConnectionActivityRepository repository = mock(ConnectionActivityRepository.class);
    private final ConnectionActivityRecorder recorder = new ConnectionActivityRecorder(
            repository, mock(PlatformTransactionManager.class), Clock.fixed(NOW, ZoneOffset.UTC));

    @AfterEach
    void clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void aPurgesRowIsWrittenAsAttemptedFirst() {
        when(repository.save(any())).thenAnswer(i -> {
            ConnectionActivity row = i.getArgument(0);
            row.setId(9L);
            return row;
        });

        assertThat(recorder.startPurge(RECIPIENT, "b", "a.txt", "v1", WRITTEN)).isEqualTo(9L);

        ArgumentCaptor<ConnectionActivity> row = ArgumentCaptor.forClass(ConnectionActivity.class);
        verify(repository).save(row.capture());
        assertThat(row.getValue().getAction()).isEqualTo(ConnectionActivityAction.PURGE);
        assertThat(row.getValue().getOutcome()).isEqualTo(ConnectionActivityOutcome.ATTEMPTED);
        assertThat(row.getValue().getOwnerUserId()).isEqualTo(1L);
        assertThat(row.getValue().getActorUserId()).isEqualTo(2L);
        assertThat(row.getValue().getActorKind()).isEqualTo(ActorKind.RECIPIENT);
        assertThat(row.getValue().getAt()).isEqualTo(NOW);
        assertThat(row.getValue().getVersionId()).isEqualTo("v1");
        assertThat(row.getValue().getVersionLastModified()).isEqualTo(WRITTEN);
    }

    @Test
    void aPurgeIsRefusedWhenItsRowCannotBeWritten() {
        when(repository.save(any())).thenThrow(new IllegalStateException("database down"));

        assertThatThrownBy(() -> recorder.startPurge(RECIPIENT, "b", "a.txt", "v1", null))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE));
    }

    @Test
    void finishingAPurgeMarksItsOutcome() {
        ConnectionActivity row = ConnectionActivity.of(
                RECIPIENT,
                ConnectionActivityAction.PURGE,
                ConnectionActivityOutcome.ATTEMPTED,
                "b",
                "a",
                "v",
                null,
                NOW);
        when(repository.findById(9L)).thenReturn(Optional.of(row));

        recorder.finishPurge(9L, false);

        assertThat(row.getOutcome()).isEqualTo(ConnectionActivityOutcome.FAILED);
        verify(repository).save(row);
    }

    /** A restore or undelete has happened; failing to record it must not turn it into an error. */
    @Test
    void aDoneChangeWhoseRowCannotBeWrittenIsOnlyLogged() {
        when(repository.save(any())).thenThrow(new IllegalStateException("database down"));

        recorder.recordDone(RECIPIENT, ConnectionActivityAction.RESTORE, "b", "a.txt", "v1", WRITTEN);

        verify(repository).save(any());
    }

    /** A share's History change is written only once the change itself has committed. */
    @Test
    void aShareHistoryChangeWaitsForTheCommit() {
        TransactionSynchronizationManager.initSynchronization();

        recorder.recordShareHistoryChanged(
                ConnectionActor.owner(CONNECTION, 1L), "r@test.com", "b", "team/", HistoryAccess.SEE);

        verify(repository, never()).save(any());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        ArgumentCaptor<ConnectionActivity> row = ArgumentCaptor.forClass(ConnectionActivity.class);
        verify(repository).save(row.capture());
        assertThat(row.getValue().getAction()).isEqualTo(ConnectionActivityAction.SHARE_HISTORY_CHANGED);
        assertThat(row.getValue().getRecipientEmail()).isEqualTo("r@test.com");
        assertThat(row.getValue().getHistoryAccess()).isEqualTo(HistoryAccess.SEE);
        assertThat(row.getValue().getObjectKey()).isEqualTo("team/");
    }
}
