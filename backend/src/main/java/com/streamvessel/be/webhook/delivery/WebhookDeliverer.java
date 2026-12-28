package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.webhook.AutomationFiles;
import com.streamvessel.be.webhook.AutomationGateways;
import com.streamvessel.be.webhook.AutomationGateways.AccessLost;
import com.streamvessel.be.webhook.AutomationNotifications;
import com.streamvessel.be.webhook.WebhookActivity;
import com.streamvessel.be.webhook.WebhookActivityRepository;
import com.streamvessel.be.webhook.WebhookDelivery;
import com.streamvessel.be.webhook.WebhookDeliveryRepository;
import com.streamvessel.be.webhook.WebhookEvent;
import com.streamvessel.be.webhook.WebhookEventRepository;
import com.streamvessel.be.webhook.WebhookSubscription;
import com.streamvessel.be.webhook.WebhookSubscriptionRepository;
import com.streamvessel.be.webhook.WebhookSubscriptionRepository.TargetHost;
import com.streamvessel.be.webhook.WebhookTrustedHostRepository;
import com.streamvessel.be.webhook.delivery.WebhookPayloads.DownloadLink;
import com.streamvessel.be.webhook.delivery.WebhookSender.SendResult;
import com.streamvessel.be.webhook.delivery.WebhookTransport.Purpose;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import com.streamvessel.be.webhook.dto.WebhookPayload;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.random.RandomGenerator;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Sends what the folder checks put in the outbox; driven by {@link WebhookDeliveryLoop}. No
 * transaction is open while storage or the target is called. See
 * {@code docs/design-notes/webhook-api.md}, Delivery. Logs name ids, never a key, URL or secret.
 */
@Slf4j
@Component
@DeliveriesEnabled
public class WebhookDeliverer {

    static final Set<AutomationStatus> SENDING = AutomationStatus.CHECKED;

    /** Longer than an attempt can take (15 s to the target, plus the link), so a live claim never lapses. */
    static final Duration LEASE = Duration.ofMinutes(2);

    static final Duration BUSY_RETRY = Duration.ofSeconds(5);
    static final Duration FAILING_LIMIT = Duration.ofDays(3);
    /** Candidates read per free slot, so hosts at their limit don't leave slots idle. */
    private static final int CANDIDATES_PER_SLOT = 4;

    private static final String NOT_PREPARED = "Not sent: StreamVessel couldn't prepare this delivery.";
    private static final String TURNED_OFF = "Not sent: the automation was turned off.";

    private final WebhookDeliveryRepository deliveries;
    private final WebhookEventRepository events;
    private final WebhookSubscriptionRepository automations;
    private final WebhookTrustedHostRepository trustedHosts;
    private final WebhookActivityRepository activities;
    private final AutomationGateways gateways;
    private final WebhookSender sender;
    private final AutomationNotifications notifications;
    private final WebhookPayloads payloads;
    private final MeterRegistry meters;
    private final Timer deliveryLatencyMetric;
    private final TransactionTemplate transactions;
    private final Clock clock;
    private final RandomGenerator random = RandomGenerator.getDefault();

    public WebhookDeliverer(
            WebhookDeliveryRepository deliveries,
            WebhookEventRepository events,
            WebhookSubscriptionRepository automations,
            WebhookTrustedHostRepository trustedHosts,
            WebhookActivityRepository activities,
            AutomationGateways gateways,
            WebhookSender sender,
            AutomationNotifications notifications,
            WebhookPayloads payloads,
            MeterRegistry meters,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this.deliveries = deliveries;
        this.events = events;
        this.automations = automations;
        this.trustedHosts = trustedHosts;
        this.activities = activities;
        this.gateways = gateways;
        this.sender = sender;
        this.notifications = notifications;
        this.payloads = payloads;
        this.meters = meters;
        this.deliveryLatencyMetric = meters.timer("automations.delivery.latency");
        this.transactions = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    /** This worker's hold on a delivery to a target at {@code host}, until {@code until}. */
    public record DeliveryLease(UUID deliveryId, String host, Instant until) {}

    /**
     * @param moreDue due deliveries were left behind (to a full host, or more than {@code max}), so
     *     the loop claims again when a send finishes
     */
    public record DeliveryLeases(List<DeliveryLease> leases, boolean moreDue) {}

    /** A slot is held for each delivery returned; the caller releases it. */
    public DeliveryLeases claim(int max, PerHostSlots slots) {
        if (max <= 0) {
            return new DeliveryLeases(List.of(), false);
        }
        List<DeliveryLease> leases = new ArrayList<>();
        Set<String> full = new HashSet<>(slots.full());
        try {
            transactions.executeWithoutResult(status -> claimInto(leases, max, slots, full));
        } catch (RuntimeException failure) {
            leases.forEach(lease -> slots.release(lease.host()));
            throw failure;
        }
        // A full host's due deliveries were left out on purpose; its sends in flight claim them.
        return new DeliveryLeases(leases, leases.size() == max || !full.isEmpty());
    }

    private void claimInto(List<DeliveryLease> leases, int max, PerHostSlots slots, Set<String> full) {
        Instant now = clock.instant();
        // Stored as the database keeps it, so the lease compares equal when read back.
        Instant until = now.plus(LEASE).truncatedTo(ChronoUnit.MILLIS);
        while (leases.size() < max) {
            // Leased rows are flushed before each query, so their new due time hides them.
            List<WebhookDelivery> due = deliveries.claimCandidates(
                    DeliveryStatus.PENDING,
                    now,
                    SENDING,
                    // JPQL has no empty "not in": a host name is never blank.
                    full.isEmpty() ? Set.of("") : full,
                    Limit.of((max - leases.size()) * CANDIDATES_PER_SLOT));
            Map<UUID, String> hosts = automations
                    .findTargetHosts(
                            due.stream().map(WebhookDelivery::getSubscriptionId).collect(Collectors.toSet()))
                    .stream()
                    .collect(Collectors.toMap(TargetHost::id, TargetHost::host));
            int before = leases.size();
            for (WebhookDelivery delivery : due) {
                String host = hosts.get(delivery.getSubscriptionId());
                if (leases.size() == max || host == null || full.contains(host)) {
                    continue;
                }
                if (!slots.tryAcquire(host)) {
                    full.add(host);
                    continue;
                }
                delivery.setNextAttemptAt(until);
                leases.add(new DeliveryLease(delivery.getId(), host, until));
            }
            if (leases.size() == before) {
                return;
            }
        }
    }

    private record DeliveryToSend(WebhookDelivery delivery, WebhookSubscription automation, WebhookEvent event) {}

    /** A target's failure is recorded, never thrown. */
    public void deliver(DeliveryLease lease) {
        DeliveryToSend toSend = transactions.execute(status -> deliveries
                .findById(lease.deliveryId())
                .filter(delivery -> delivery.getStatus() == DeliveryStatus.PENDING
                        && lease.until().equals(delivery.getNextAttemptAt()))
                .flatMap(delivery -> automations
                        .findById(delivery.getSubscriptionId())
                        .flatMap(automation -> events.findById(delivery.getEventId())
                                .map(event -> new DeliveryToSend(delivery, automation, event))))
                .orElse(null));
        if (toSend == null) {
            // Taken over after the lease ran out, or deleted with its automation.
            return;
        }
        WebhookSubscription automation = toSend.automation();
        Instant now = clock.instant();
        if (!SENDING.contains(automation.getStatus())
                || !trustedHosts.existsByUserIdAndHost(automation.getUserId(), automation.getTargetHost())) {
            // Paused, turned off or its address removed since the claim: it waits.
            release(lease, now);
            return;
        }
        WebhookPayload payload;
        WebhookSender.Target target;
        try {
            payload = withFreshLink(
                    automation, ObjectCreatedEvent.fromJson(toSend.event().getPayload()), now);
            target = sender.targetOf(automation, now);
        } catch (AccessLost lost) {
            drop(lease, toSend, lost.getMessage());
            return;
        } catch (RuntimeException failure) {
            log.warn(
                    "Delivery {} of automation {} could not be prepared",
                    lease.deliveryId(),
                    automation.getId(),
                    failure);
            notPrepared(lease, toSend, now);
            return;
        }
        SendResult result;
        try {
            result = sender.send(target, toSend.event().getId(), WebhookPayloads.toJson(payload), Purpose.DELIVERY);
        } catch (RuntimeException failure) {
            // Signing failed and nothing left the process. Without this the lease would lapse and
            // the delivery come back every 2 minutes for ever.
            log.warn(
                    "Delivery {} of automation {} could not be signed",
                    lease.deliveryId(),
                    automation.getId(),
                    failure);
            notPrepared(lease, toSend, now);
            return;
        }
        Instant answeredAt = clock.instant();
        if (result.busy()) {
            release(lease, answeredAt.plus(BUSY_RETRY));
        } else if (result.delivered()) {
            delivered(lease, toSend, result, answeredAt);
        } else if (result.gone()) {
            targetGone(lease, toSend, result, answeredAt);
        } else {
            failed(lease, toSend, result, answeredAt);
        }
    }

    private WebhookPayload withFreshLink(WebhookSubscription automation, ObjectCreatedEvent event, Instant now)
            throws AccessLost {
        if (!automation.getConnectionId().equals(event.connectionId())
                || !automation.getBucket().equals(event.bucket())
                || !AutomationFiles.of(automation).matches(event.key())) {
            throw new AccessLost(AccessLost.Reason.FILE_NOT_WATCHED);
        }
        StorageGateway gateway = gateways.openToRead(automation, event.key());
        DownloadLink link =
                WebhookPayloads.presign(gateway, automation.getBucket(), event.key(), automation.getLinkMinutes(), now);
        return payloads.objectCreated(forAutomation(event, automation.getId()), link);
    }

    private static ObjectCreatedEvent forAutomation(ObjectCreatedEvent event, UUID automationId) {
        return new ObjectCreatedEvent(
                event.id(),
                event.occurredAt(),
                automationId,
                event.connectionId(),
                event.bucket(),
                event.key(),
                event.size(),
                event.etag(),
                event.contentType(),
                event.lastModified(),
                event.source());
    }

    private void delivered(DeliveryLease lease, DeliveryToSend toSend, SendResult result, Instant now) {
        UUID automationId = toSend.automation().getId();
        if (record(lease, toSend, DeliveryStatus.DELIVERED, attemptAfter(toSend), null, now, result, () -> {
            automations.recordDelivered(automationId, now, result.statusCode());
            automations.moveStatus(automationId, AutomationStatus.FAILING, AutomationStatus.ACTIVE);
        })) {
            count("delivered", result);
            deliveryLatencyMetric.record(Duration.between(toSend.event().getCreatedAt(), now));
        }
    }

    private void targetGone(DeliveryLease lease, DeliveryToSend toSend, SendResult result, Instant now) {
        UUID automationId = toSend.automation().getId();
        if (record(lease, toSend, DeliveryStatus.DEAD, attemptAfter(toSend), null, now, result, () -> {
            automations.recordFailed(automationId, now, result.statusCode());
            automations.addMissed(automationId, 1);
        })) {
            count("gone", result);
            turnOff(automationId, ActivityAction.TARGET_GONE);
        }
    }

    private void failed(DeliveryLease lease, DeliveryToSend toSend, SendResult result, Instant now) {
        WebhookSubscription automation = toSend.automation();
        NextAttempt next = nextAttempt(toSend, now);
        if (!record(lease, toSend, next.status(), next.attempt(), next.at(), now, result, () -> {
            automations.recordFailed(automation.getId(), now, result.statusCode());
            automations.moveStatus(automation.getId(), AutomationStatus.ACTIVE, AutomationStatus.FAILING);
            automations.addMissed(automation.getId(), next.missed());
        })) {
            return;
        }
        count(next.status() == DeliveryStatus.DEAD ? "dead" : "retrying", result);
        // A pre-check on the value read at the claim; turnOff decides on the row.
        Instant failingSince = automation.getFailingSince() == null ? now : automation.getFailingSince();
        if (!failingSince.isAfter(now.minus(FAILING_LIMIT))) {
            turnOff(automation.getId(), ActivityAction.DELIVERIES_FAILED);
        }
    }

    /** Our side failed, not the target: retried on the schedule, but the automation is never marked failing. */
    private void notPrepared(DeliveryLease lease, DeliveryToSend toSend, Instant now) {
        NextAttempt next = nextAttempt(toSend, now);
        SendResult result = new SendResult(null, NOT_PREPARED, 0, false);
        if (record(
                lease,
                toSend,
                next.status(),
                next.attempt(),
                next.at(),
                now,
                result,
                () -> automations.addMissed(toSend.automation().getId(), next.missed()))) {
            count("not_prepared", result);
        }
    }

    /** Ends a delivery that must not be sent, without counting an attempt against the target. */
    private void drop(DeliveryLease lease, DeliveryToSend toSend, String reason) {
        SendResult result = new SendResult(null, reason, 0, false);
        int attemptsSoFar = toSend.delivery().getAttempt();
        if (record(
                lease,
                toSend,
                DeliveryStatus.DEAD,
                attemptsSoFar,
                null,
                clock.instant(),
                result,
                () -> automations.addMissed(toSend.automation().getId(), 1))) {
            count("dropped", result);
            log.info(
                    "Delivery {} of automation {} dropped",
                    lease.deliveryId(),
                    toSend.automation().getId());
        }
    }

    private record NextAttempt(int attempt, Instant at, DeliveryStatus status) {
        int missed() {
            return status == DeliveryStatus.DEAD ? 1 : 0;
        }
    }

    private NextAttempt nextAttempt(DeliveryToSend toSend, Instant now) {
        int attempt = attemptAfter(toSend);
        Optional<Instant> at = RetrySchedule.next(attempt, now, random);
        return new NextAttempt(attempt, at.orElse(null), at.isPresent() ? DeliveryStatus.PENDING : DeliveryStatus.DEAD);
    }

    private static int attemptAfter(DeliveryToSend toSend) {
        return toSend.delivery().getAttempt() + 1;
    }

    private void release(DeliveryLease lease, Instant dueAgain) {
        transactions.executeWithoutResult(
                status -> deliveries.release(lease.deliveryId(), lease.until(), DeliveryStatus.PENDING, dueAgain));
    }

    /** False, and nothing written, when the automation is gone or another worker took the delivery over. */
    private boolean record(
            DeliveryLease lease,
            DeliveryToSend toSend,
            DeliveryStatus status,
            int attempt,
            Instant nextAttemptAt,
            Instant now,
            SendResult result,
            Runnable onAutomation) {
        WebhookSubscription automation = toSend.automation();
        return Boolean.TRUE.equals(transactions.execute(transaction -> {
            // The automation's row lock first, as every writer takes it (webhook-api.md).
            if (automations
                    .findByIdAndUserIdAndLock(automation.getId(), automation.getUserId())
                    .isEmpty()) {
                return false;
            }
            int recorded = deliveries.recordAttempt(
                    lease.deliveryId(),
                    lease.until(),
                    DeliveryStatus.PENDING,
                    status,
                    attempt,
                    nextAttemptAt,
                    now,
                    result.statusCode(),
                    result.delivered() ? null : truncate(result.reason()),
                    result.durationMs());
            if (recorded == 0) {
                return false;
            }
            onAutomation.run();
            return true;
        }));
    }

    /**
     * {@code reason} is {@link ActivityAction#TARGET_GONE} or {@link ActivityAction#DELIVERIES_FAILED}; the
     * latter is decided on the row, not on what the caller read.
     * Only the call that turns it off ends its deliveries and tells the owner; false otherwise.
     */
    public boolean turnOff(UUID automationId, ActivityAction reason) {
        Instant now = clock.instant();
        WebhookSubscription turnedOff = transactions.execute(status -> {
            Optional<WebhookSubscription> locked = automations
                    .findUserIdById(automationId)
                    .flatMap(owner -> automations.findByIdAndUserIdAndLock(automationId, owner));
            if (locked.isEmpty()) {
                return null;
            }
            int changed = reason == ActivityAction.TARGET_GONE
                    ? automations.turnOff(automationId, SENDING, AutomationStatus.DISABLED)
                    : automations.turnOffFailingSince(
                            automationId,
                            AutomationStatus.FAILING,
                            now.minus(FAILING_LIMIT),
                            AutomationStatus.DISABLED);
            if (changed == 0) {
                return null;
            }
            WebhookActivity activity = new WebhookActivity();
            activity.setSubscriptionId(automationId);
            activity.setAction(reason);
            activity.setAt(now);
            activities.save(activity);
            int ended =
                    deliveries.endPending(automationId, DeliveryStatus.PENDING, DeliveryStatus.DEAD, now, TURNED_OFF);
            automations.addMissed(automationId, ended);
            return locked.get();
        });
        if (turnedOff == null) {
            return false;
        }
        log.info("Automation {} turned off: {}", automationId, reason);
        meters.counter("automations.turned_off", "reason", reason.name().toLowerCase(Locale.ROOT))
                .increment();
        notifications.turnedOff(automationId, turnedOff.getUserId(), turnedOff.getName(), reason);
        return true;
    }

    /** For automations with no delivery left to notice it at send time. */
    public int turnOffLongFailing() {
        Instant before = clock.instant().minus(FAILING_LIMIT);
        int turnedOff = 0;
        for (UUID id : automations.findIdsFailingSince(AutomationStatus.FAILING, before)) {
            if (turnOff(id, ActivityAction.DELIVERIES_FAILED)) {
                turnedOff++;
            }
        }
        return turnedOff;
    }

    public void purge(Duration retention) {
        Instant before = clock.instant().minus(retention);
        Integer deliveriesRemoved =
                transactions.execute(status -> deliveries.deleteFinishedBefore(before, DeliveryStatus.PENDING));
        Integer eventsRemoved = transactions.execute(status -> events.deleteUnusedCreatedBefore(before));
        log.info("Automations purge: {} deliveries, {} events", deliveriesRemoved, eventsRemoved);
    }

    public long backlog() {
        return deliveries.countByStatus(DeliveryStatus.PENDING);
    }

    private void count(String outcome, SendResult result) {
        String statusClass = result.statusCode() == null ? "none" : (result.statusCode() / 100) + "xx";
        meters.counter("automations.deliveries", "outcome", outcome, "status", statusClass)
                .increment();
    }

    private static String truncate(String reason) {
        return reason == null || reason.length() <= 500 ? reason : reason.substring(0, 499) + "…";
    }
}
