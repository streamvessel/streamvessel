package com.streamvessel.be.activity;

import com.streamvessel.be.repository.entity.HistoryAccess;
import java.time.Clock;
import java.time.Instant;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

/**
 * Writes a connection's activity. Every row is written whatever the actor's own audit setting.
 * A purge's row is written before the purge and the purge is refused without it; every other row
 * is written after the change, and a failure to write it is logged, never undoes the change. See
 * docs/design-notes/connection-activity.md.
 */
@Slf4j
@Component
public class ConnectionActivityRecorder {

    private final ConnectionActivityRepository repository;
    private final TransactionTemplate ownTransaction;
    private final Clock clock;

    public ConnectionActivityRecorder(
            ConnectionActivityRepository repository, PlatformTransactionManager transactionManager, Clock clock) {
        this.repository = repository;
        this.ownTransaction = new TransactionTemplate(transactionManager);
        this.ownTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /**
     * A change that is done: a restore, one file undeleted, or the bucket's versioning changed. A
     * restore names its version by id and by when it was written.
     */
    public void recordDone(
            ConnectionActor actor,
            ConnectionActivityAction action,
            String bucket,
            String key,
            String versionId,
            Instant versionLastModified) {
        afterCommit(() -> ConnectionActivity.of(
                actor,
                action,
                ConnectionActivityOutcome.COMPLETED,
                bucket,
                key,
                versionId,
                versionLastModified,
                clock.instant()));
    }

    /** A share's History setting was changed by the owner, recorded once the change commits. */
    public void recordShareHistoryChanged(
            ConnectionActor actor, String recipientEmail, String bucket, String keyPrefix, HistoryAccess history) {
        afterCommit(() -> {
            ConnectionActivity row = ConnectionActivity.of(
                    actor,
                    ConnectionActivityAction.SHARE_HISTORY_CHANGED,
                    ConnectionActivityOutcome.COMPLETED,
                    bucket,
                    keyPrefix,
                    null,
                    null,
                    clock.instant());
            row.setRecipientEmail(recipientEmail);
            row.setHistoryAccess(history);
            return row;
        });
    }

    /**
     * Writes a purge's row as attempted, committed before the purge is sent. A row that cannot be
     * written refuses the purge with 503, so no version is deleted for good unrecorded.
     * {@code versionLastModified} is null where the provider gave none, as for a delete marker.
     */
    public Long startPurge(
            ConnectionActor actor, String bucket, String key, String versionId, Instant versionLastModified) {
        try {
            return ownTransaction.execute(status -> repository
                    .save(ConnectionActivity.of(
                            actor,
                            ConnectionActivityAction.PURGE,
                            ConnectionActivityOutcome.ATTEMPTED,
                            bucket,
                            key,
                            versionId,
                            versionLastModified,
                            clock.instant()))
                    .getId());
        } catch (RuntimeException e) {
            log.error("Could not record a purge on connection {}; the purge is refused", actor.connectionId(), e);
            throw new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE, "The purge could not be recorded, so nothing was deleted");
        }
    }

    /** Marks a purge's row with how it ended. A row left attempted says the outcome was never learned. */
    public void finishPurge(Long rowId, boolean completed) {
        try {
            ownTransaction.executeWithoutResult(status -> repository
                    .findById(rowId)
                    .ifPresent(row -> {
                        row.setOutcome(
                                completed ? ConnectionActivityOutcome.COMPLETED : ConnectionActivityOutcome.FAILED);
                        repository.save(row);
                    }));
        } catch (RuntimeException e) {
            log.error("Could not record how purge row {} ended", rowId, e);
        }
    }

    private void afterCommit(Supplier<ConnectionActivity> row) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    write(row.get());
                }
            });
        } else {
            write(row.get());
        }
    }

    private void write(ConnectionActivity row) {
        try {
            ownTransaction.executeWithoutResult(status -> repository.save(row));
        } catch (RuntimeException e) {
            log.error("Could not record {} on connection {}", row.getAction(), row.getConnectionId(), e);
        }
    }
}
