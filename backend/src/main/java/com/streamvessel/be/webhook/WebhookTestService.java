package com.streamvessel.be.webhook;

import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.webhook.AutomationGateways.AccessLost;
import com.streamvessel.be.webhook.WebhookSubscriptionService.CheckedDraft;
import com.streamvessel.be.webhook.delivery.EventIds;
import com.streamvessel.be.webhook.delivery.ObjectCreatedEvent;
import com.streamvessel.be.webhook.delivery.WebhookPayloads;
import com.streamvessel.be.webhook.delivery.WebhookSender;
import com.streamvessel.be.webhook.delivery.WebhookSender.SendResult;
import com.streamvessel.be.webhook.delivery.WebhookSender.Target;
import com.streamvessel.be.webhook.delivery.WebhookTransport.Purpose;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.CreateAutomationRequest;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import com.streamvessel.be.webhook.dto.EventSource;
import com.streamvessel.be.webhook.dto.TestResult;
import com.streamvessel.be.webhook.dto.WebhookPayload;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Runs on the request thread, with no transaction open while storage or the target is called. A saved
 * automation's test is recorded as a test delivery; a draft's is not.
 */
@Service
public class WebhookTestService {

    private final WebhookSubscriptionService automationService;
    private final WebhookSubscriptionRepository automations;
    private final WebhookEventRepository events;
    private final WebhookDeliveryRepository deliveries;
    private final AutomationGateways gateways;
    private final WebhookPayloads payloads;
    private final WebhookSender sender;
    private final TransactionTemplate transactions;
    private final Clock clock;

    WebhookTestService(
            WebhookSubscriptionService automationService,
            WebhookSubscriptionRepository automations,
            WebhookEventRepository events,
            WebhookDeliveryRepository deliveries,
            AutomationGateways gateways,
            WebhookPayloads payloads,
            WebhookSender sender,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this.automationService = automationService;
        this.automations = automations;
        this.events = events;
        this.deliveries = deliveries;
        this.gateways = gateways;
        this.payloads = payloads;
        this.sender = sender;
        this.transactions = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    /** @param stored the outbox row's payload: the event as the folder check stores one, without its link */
    private record TestSend(WebhookPayload payload, String stored, SendResult result) {

        TestResult toResult(UUID deliveryId) {
            return new TestResult(
                    deliveryId,
                    payload.key(),
                    result.statusCode(),
                    result.reason(),
                    result.durationMs(),
                    result.delivered());
        }
    }

    public TestResult test(WebhookCaller caller, UUID id) {
        WebhookSubscription automation = automationService.prepareTest(caller, id);
        StorageGateway gateway;
        try {
            gateway = gateways.open(automation);
        } catch (AccessLost lost) {
            throw ConnectionShareService.connectionNotFound();
        }
        Instant now = clock.instant();
        TestSend send = sendNewest(
                gateway,
                AutomationFiles.of(automation),
                automation.getId(),
                automation.getConnectionId(),
                automation.getBucket(),
                automation.getLinkMinutes(),
                sender.targetOf(automation, now));
        UUID deliveryId = transactions.execute(status -> record(automation, send, now));
        return send.toResult(deliveryId);
    }

    /** Null when the automation was deleted meanwhile: the answer still goes back, nothing is kept. */
    private UUID record(WebhookSubscription tested, TestSend send, Instant now) {
        // Row lock first, as every writer takes it.
        Optional<WebhookSubscription> locked = automations.findByIdAndUserIdAndLock(tested.getId(), tested.getUserId());
        if (locked.isEmpty()) {
            return null;
        }
        // An edit to another address during the test must not end that address's failing window.
        if (send.result().delivered() && locked.get().getTargetUrl().equals(tested.getTargetUrl())) {
            automations.recordRecovered(tested.getId());
            automations.moveStatus(tested.getId(), AutomationStatus.FAILING, AutomationStatus.ACTIVE);
        }
        WebhookPayload payload = send.payload();
        WebhookEvent event = new WebhookEvent();
        event.setId(payload.id());
        event.setConnectionId(tested.getConnectionId());
        event.setBucket(tested.getBucket());
        event.setObjectKey(payload.key());
        event.setSize(payload.size());
        event.setType(payload.type().wireName());
        event.setPayload(send.stored());
        event.setCreatedAt(now);
        events.save(event);

        SendResult result = send.result();
        WebhookDelivery delivery = new WebhookDelivery();
        delivery.setEventId(payload.id());
        delivery.setSubscriptionId(tested.getId());
        delivery.setTest(true);
        delivery.setStatus(result.delivered() ? DeliveryStatus.DELIVERED : DeliveryStatus.DEAD);
        delivery.setAttempt(1);
        delivery.setLastAttemptAt(clock.instant());
        delivery.setLastStatusCode(result.statusCode());
        delivery.setLastError(result.delivered() ? null : result.reason());
        delivery.setLastDurationMs(result.durationMs());
        delivery.setCreatedAt(now);
        return deliveries.save(delivery).getId();
    }

    /** Signed only with the body's own secret: an unsaved automation has none of ours. */
    TestResult draftTest(WebhookCaller caller, CreateAutomationRequest request) {
        CheckedDraft draft = automationService.prepareDraftTest(caller, request);
        StorageGateway gateway =
                gateways.gateway(draft.access(), caller.scopes(), request.connectionId(), request.bucket());
        List<String> secrets =
                request.signatureEnabled() && request.secret() != null ? List.of(request.secret()) : List.of();
        Target target = new Target(
                draft.url(),
                secrets,
                request.header() == null ? null : request.header().name(),
                request.header() == null ? null : request.header().value());
        return sendNewest(
                        gateway,
                        new AutomationFiles(draft.folder(), request.recursive(), request.glob()),
                        null,
                        request.connectionId(),
                        request.bucket(),
                        request.linkMinutes(),
                        target)
                .toResult(null);
    }

    private TestSend sendNewest(
            StorageGateway gateway,
            AutomationFiles files,
            UUID automationId,
            UUID connectionId,
            String bucket,
            int linkMinutes,
            Target target) {
        Instant now = clock.instant();
        String id = EventIds.next();
        Optional<ObjectCreatedEvent> found = files.newest(gateway, bucket)
                .map(file -> new ObjectCreatedEvent(
                        id,
                        now,
                        automationId,
                        connectionId,
                        bucket,
                        file.getKey(),
                        file.getSize() == null ? 0 : file.getSize(),
                        null,
                        null,
                        file.getLastModified().toInstant(),
                        EventSource.TEST));
        WebhookPayload payload = found.map(event -> payloads.objectCreated(
                        event, WebhookPayloads.presign(gateway, bucket, event.key(), linkMinutes, now)))
                .orElseGet(() -> payloads.automationTest(id, now, automationId, connectionId, bucket));
        SendResult result = sender.send(target, id, WebhookPayloads.toJson(payload), Purpose.TEST);
        String stored = found.map(ObjectCreatedEvent::toJson)
                .orElseGet(() -> new String(WebhookPayloads.toJson(payload), StandardCharsets.UTF_8));
        return new TestSend(payload, stored, result);
    }
}
