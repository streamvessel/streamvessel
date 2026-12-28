package com.streamvessel.be.webhook.check;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.storage.changes.ChangeDetector;
import com.streamvessel.be.service.storage.changes.SeenCodec;
import com.streamvessel.be.webhook.WebhookActivity;
import com.streamvessel.be.webhook.WebhookActivityRepository;
import com.streamvessel.be.webhook.WebhookDelivery;
import com.streamvessel.be.webhook.WebhookDeliveryRepository;
import com.streamvessel.be.webhook.WebhookEvent;
import com.streamvessel.be.webhook.WebhookEventRepository;
import com.streamvessel.be.webhook.WebhookSubscription;
import com.streamvessel.be.webhook.WebhookSubscriptionRepository;
import com.streamvessel.be.webhook.WebhookTrustedHostRepository;
import com.streamvessel.be.webhook.delivery.EventIds;
import com.streamvessel.be.webhook.delivery.ObjectCreatedEvent;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import com.streamvessel.be.webhook.dto.EventSource;
import com.streamvessel.be.webhook.dto.EventType;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Two short transactions per check, so none spans the listing: {@link #takeDueChecks} marks due
 * automations taken, so other workers leave them alone, and each save locks the row and writes only
 * if nothing changed the automation meanwhile ({@link WatchedFolder#isUnchangedIn}), it is still
 * checked and its address still approved.
 *
 * A discarded save loses nothing: the floor did not move, so the next check finds the same files.
 */
@Slf4j
@Component
@FolderChecksEnabled
class WatchedFolderRepository {

    /** How long to wait after the 1st, 2nd, 3rd, and every later failed check in a row. */
    private static final List<Duration> BACKOFF =
            List.of(Duration.ofMinutes(1), Duration.ofMinutes(5), Duration.ofMinutes(15), Duration.ofMinutes(60));

    enum SaveResult {
        /** The automation was edited, paused or deleted during the check, or another check saved first; nothing was written. */
        DISCARDED,
        /** Written; the automation keeps being checked. */
        SAVED,
        /** Written, and the automation is no longer checked; the caller tells the owner. */
        TURNED_OFF
    }

    private final WebhookSubscriptionRepository subscriptions;
    private final WebhookEventRepository events;
    private final WebhookDeliveryRepository deliveries;
    private final WebhookActivityRepository activities;
    private final WebhookTrustedHostRepository trustedHosts;
    private final FolderCheckProperties properties;
    private final TransactionTemplate transactions;

    WatchedFolderRepository(
            WebhookSubscriptionRepository subscriptions,
            WebhookEventRepository events,
            WebhookDeliveryRepository deliveries,
            WebhookActivityRepository activities,
            WebhookTrustedHostRepository trustedHosts,
            FolderCheckProperties properties,
            PlatformTransactionManager transactionManager) {
        this.subscriptions = subscriptions;
        this.events = events;
        this.deliveries = deliveries;
        this.activities = activities;
        this.trustedHosts = trustedHosts;
        this.properties = properties;
        this.transactions = new TransactionTemplate(transactionManager);
    }

    // ---- taking due checks -----------------------------------------------------------------

    List<WatchedFolder> takeDueChecks(int limit, Instant now) {
        return transactions.execute(status -> {
            List<WatchedFolder> taken = subscriptions.lockDueChecks(now, PageRequest.of(0, limit)).stream()
                    .map(WatchedFolder::of)
                    .toList();
            if (!taken.isEmpty()) {
                subscriptions.markTaken(
                        taken.stream().map(WatchedFolder::automationId).toList(), now.plus(properties.getTakenFor()));
            }
            return taken;
        });
    }

    Instant oldestWaitingSince(Instant now) {
        return subscriptions.oldestWaitingSince(now);
    }

    // ---- saves ------------------------------------------------------------------------------

    /**
     * Queues the new files and moves the floor, in one transaction, so the floor never passes a
     * file that isn't queued. Past the backlog cap a new file only adds to {@code missed_events}.
     */
    SaveResult saveNewFiles(WatchedFolder folder, ChangeDetector.Result result, Instant now) {
        // Counted and built before the row is locked, so the lock covers only the inserts. Two checks
        // overlapping can pass the cap by one check's files; only one of them saves.
        List<S3ObjectBrief> newFiles = result.newFiles();
        int room = newFiles.isEmpty() ? 0 : roomInBacklog(folder.automationId());
        List<WebhookEvent> newEvents = newFiles.stream()
                .limit(room)
                .map(file -> newEvent(folder, file, now))
                .toList();
        int missed = newFiles.size() - newEvents.size();
        return saveIfUnchanged(folder, automation -> {
            queueDeliveries(automation, newEvents, now);
            if (missed > 0) {
                automation.setMissedEvents(automation.getMissedEvents() + missed);
                log.warn("Automation {} backlog is full; {} new files counted as missed", automation.getId(), missed);
            }
            automation.setScanFloor(result.floor());
            automation.setScanSeen(SeenCodec.pack(result.seen()));
            automation.setLastCheckedAt(now);
            automation.setNextCheckAt(now.plusSeconds(automation.getIntervalSeconds()));
            automation.clearCheckFailures();
            return SaveResult.SAVED;
        });
    }

    /** More files than the cap: checks stop, the floor stays, the owner is told once. */
    SaveResult saveTooLarge(WatchedFolder folder, Instant now) {
        return saveIfUnchanged(folder, automation -> {
            turnOff(automation, AutomationStatus.TOO_LARGE, ActivityAction.TOO_LARGE, now);
            automation.setLastCheckedAt(now);
            automation.clearCheckFailures();
            return SaveResult.TURNED_OFF;
        });
    }

    SaveResult saveAccessLost(WatchedFolder folder, Instant now) {
        return saveIfUnchanged(folder, automation -> {
            turnOff(automation, AutomationStatus.DISABLED, ActivityAction.ACCESS_LOST, now);
            return SaveResult.TURNED_OFF;
        });
    }

    /** {@code errorCode} is the provider's code, or why it never answered; never a message, which can name a key. */
    SaveResult saveFailure(WatchedFolder folder, String errorCode, Instant now) {
        return saveIfUnchanged(folder, automation -> {
            if (automation.getCheckFailingSince() == null) {
                automation.setCheckFailingSince(now);
            }
            automation.setCheckFailures(automation.getCheckFailures() + 1);
            automation.setCheckError(errorCode.length() > 100 ? errorCode.substring(0, 100) : errorCode);

            boolean failingTooLong =
                    !now.isBefore(automation.getCheckFailingSince().plus(properties.getGiveUpAfter()));
            if (failingTooLong) {
                turnOff(automation, AutomationStatus.DISABLED, ActivityAction.CHECKS_FAILED, now);
                return SaveResult.TURNED_OFF;
            }
            automation.setNextCheckAt(now.plus(backoff(automation.getCheckFailures())));
            return SaveResult.SAVED;
        });
    }

    private static Duration backoff(int failures) {
        int index = Math.min(failures, BACKOFF.size()) - 1;
        return BACKOFF.get(index);
    }

    /**
     * Saves only if nothing changed the automation since it was taken, it is still checked, and its
     * address is still approved (removing one changes no automation, so the revision can't show it).
     * The row lock makes an API change and a save wait for each other instead of overwriting.
     */
    private SaveResult saveIfUnchanged(WatchedFolder folder, Function<WebhookSubscription, SaveResult> write) {
        return transactions.execute(status -> {
            WebhookSubscription automation = subscriptions
                    .findByIdAndUserIdAndLock(folder.automationId(), folder.ownerId())
                    .orElse(null);
            if (automation == null
                    || !folder.isUnchangedIn(automation)
                    || !automation.getStatus().isChecked()
                    || !trustedHosts.existsByUserIdAndHost(automation.getUserId(), automation.getTargetHost())) {
                return SaveResult.DISCARDED;
            }
            automation.setWatchRevision(automation.getWatchRevision() + 1);
            automation.setTakenUntil(null);
            return write.apply(automation);
        });
    }

    // ---- writing the outbox -----------------------------------------------------------------

    private int roomInBacklog(UUID automationId) {
        long pending = deliveries.countBySubscriptionIdAndStatus(automationId, DeliveryStatus.PENDING);
        return (int) Math.max(0, properties.getMaxWaitingDeliveries() - pending);
    }

    /** Saves the events and one delivery for each; Hibernate batches the inserts. */
    private void queueDeliveries(WebhookSubscription automation, List<WebhookEvent> newEvents, Instant now) {
        if (newEvents.isEmpty()) {
            return;
        }
        events.saveAll(newEvents);
        deliveries.saveAll(newEvents.stream()
                .map(event -> newDelivery(automation, event.getId(), now))
                .toList());
    }

    private static WebhookEvent newEvent(WatchedFolder folder, S3ObjectBrief file, Instant now) {
        String eventId = EventIds.next();
        long size = file.getSize() == null ? 0 : file.getSize();
        // A listing has no content type, and its ETag isn't what the payload promises, so both are null.
        ObjectCreatedEvent payload = new ObjectCreatedEvent(
                eventId,
                now,
                folder.automationId(),
                folder.connectionId(),
                folder.bucket(),
                file.getKey(),
                size,
                null,
                null,
                file.getLastModified().toInstant(),
                EventSource.SCAN);

        WebhookEvent event = new WebhookEvent();
        event.setId(eventId);
        event.setConnectionId(folder.connectionId());
        event.setBucket(folder.bucket());
        event.setObjectKey(file.getKey());
        event.setSize(size);
        event.setType(EventType.OBJECT_CREATED.wireName());
        event.setPayload(payload.toJson());
        event.setCreatedAt(now);
        return event;
    }

    private static WebhookDelivery newDelivery(WebhookSubscription automation, String eventId, Instant now) {
        WebhookDelivery delivery = new WebhookDelivery();
        delivery.setEventId(eventId);
        delivery.setSubscriptionId(automation.getId());
        delivery.setTest(false);
        delivery.setStatus(DeliveryStatus.PENDING);
        delivery.setAttempt(0);
        delivery.setNextAttemptAt(now);
        delivery.setCreatedAt(now);
        return delivery;
    }

    /** The activity row has no actor: the server did it. The caller tells the owner after commit. */
    private void turnOff(WebhookSubscription automation, AutomationStatus status, ActivityAction reason, Instant now) {
        automation.setStatus(status);
        activities.save(WebhookActivity.of(automation.getId(), reason, null, null, null, now));
    }
}
