package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.webhook.WebhookDelivery;
import com.streamvessel.be.webhook.WebhookDeliveryRepository;
import com.streamvessel.be.webhook.WebhookEvent;
import com.streamvessel.be.webhook.WebhookEventRepository;
import com.streamvessel.be.webhook.WebhookSubscriptionRepository;
import com.streamvessel.be.webhook.delivery.EventIds;
import com.streamvessel.be.webhook.delivery.ObjectCreatedEvent;
import com.streamvessel.be.webhook.delivery.PerHostSlots;
import com.streamvessel.be.webhook.delivery.WebhookDeliverer;
import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLease;
import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLeases;
import com.streamvessel.be.webhook.delivery.WebhookTransport;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import com.streamvessel.be.webhook.dto.EventSource;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * The delivery worker against real PostgreSQL and storage, with a recording target in place of
 * the outbound guard. Events are queued the way the folder check queues them; the loop never
 * polls, so each test claims and delivers by hand.
 */
@TestPropertySource(
        properties = {
            "app.automations.delivery.enabled=true",
            "app.automations.delivery.poll-interval=1000d",
            "app.automations.housekeeping-interval=1000d"
        })
class WebhookDeliveryIT extends AbstractS3E2ETest {

    private static final String OWNER = "delivery-owner@test.com";
    private static final String BUCKET = "automations-delivery";
    private static final String HOOKS = "hooks.example.test";
    private static final String OTHER_HOOKS = "other.example.test";
    private static final String KEY = "raw/invoice-42.pdf";
    private static final String CONTENT = "%PDF invoice";
    private static final String NOT_PREPARED = "Not sent: StreamVessel couldn't prepare this delivery.";

    @Autowired
    private WebhookDeliverer deliverer;

    @Autowired
    private WebhookEventRepository events;

    @Autowired
    private WebhookDeliveryRepository deliveries;

    @Autowired
    private WebhookSubscriptionRepository automations;

    @Autowired
    private EncryptorService encryptor;

    @Autowired
    private RecordingWebhookTarget target;

    @Autowired
    private RecordingUserNotifier notifier;

    @Autowired
    private JdbcTemplate jdbc;

    private Long ownerId;
    private UUID connectionId;
    private Session session;
    private String automationId;
    private String secret;

    @BeforeEach
    void seed() {
        jdbc.update("delete from webhook_delivery");
        jdbc.update("delete from webhook_event");
        jdbc.update("delete from webhook_activity");
        jdbc.update("delete from webhook_subscription");
        jdbc.update("delete from webhook_trusted_host");
        ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "deliveries");
        session = login(OWNER);
        freshBucket(BUCKET);
        adminS3().putObject(put -> put.bucket(BUCKET).key(KEY), RequestBody.fromString(CONTENT));
        JsonPath created = create(HOOKS);
        automationId = created.getString("automation.id");
        secret = created.getString("secret");
        target.clear();
        notifier.clear();
    }

    /** An automation on the test folder, sending to {@code host}, approved by the web session. */
    private JsonPath create(String host) {
        Map<String, Object> form = new HashMap<>();
        form.put("name", "Invoices to " + host);
        form.put("connectionId", connectionId.toString());
        form.put("bucket", BUCKET);
        form.put("prefix", "raw");
        form.put("targetUrl", "https://" + host + "/hook");
        return as(session)
                .contentType(ContentType.JSON)
                .body(form)
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .extract()
                .jsonPath();
    }

    private UUID queue() {
        return queue(automationId);
    }

    /** What the folder check writes: the payload without its link, and a delivery due now. */
    private UUID queue(String forAutomation) {
        Instant now = Instant.now();
        ObjectCreatedEvent found = new ObjectCreatedEvent(
                EventIds.next(),
                now,
                UUID.fromString(forAutomation),
                connectionId,
                BUCKET,
                KEY,
                CONTENT.length(),
                null,
                null,
                now.minusSeconds(30),
                EventSource.SCAN);
        WebhookEvent event = new WebhookEvent();
        event.setId(found.id());
        event.setConnectionId(connectionId);
        event.setBucket(BUCKET);
        event.setObjectKey(KEY);
        event.setSize((long) CONTENT.length());
        event.setType("object.created");
        event.setPayload(found.toJson());
        event.setCreatedAt(now);
        events.save(event);
        WebhookDelivery delivery = new WebhookDelivery();
        delivery.setEventId(found.id());
        delivery.setSubscriptionId(UUID.fromString(forAutomation));
        delivery.setStatus(DeliveryStatus.PENDING);
        delivery.setNextAttemptAt(now);
        delivery.setCreatedAt(now);
        return deliveries.save(delivery).getId();
    }

    private static PerHostSlots unlimited() {
        return new PerHostSlots(Integer.MAX_VALUE);
    }

    private DeliveryLease leaseOne() {
        return deliverer.claim(1, unlimited()).leases().getFirst();
    }

    private int deliverDue() {
        List<DeliveryLease> leases = deliverer.claim(16, unlimited()).leases();
        leases.forEach(deliverer::deliver);
        return leases.size();
    }

    private Map<String, Object> delivery(UUID id) {
        return jdbc.queryForMap("select * from webhook_delivery where id = ?", id);
    }

    private Map<String, Object> automation() {
        return jdbc.queryForMap("select * from webhook_subscription where id = ?", UUID.fromString(automationId));
    }

    private static Instant instant(Object timestamp) {
        return ((Timestamp) timestamp).toInstant();
    }

    private void setOnDelivery(UUID id, String assignment, Object value) {
        jdbc.update("update webhook_delivery set " + assignment + " where id = ?", value, id);
    }

    private void setOnAutomation(String assignment, Object value) {
        jdbc.update(
                "update webhook_subscription set " + assignment + " where id = ?",
                value,
                UUID.fromString(automationId));
    }

    private void failingSince(Duration ago) {
        setOnAutomation(
                "status = 'FAILING', failing_since = ?",
                Timestamp.from(Instant.now().minus(ago)));
    }

    // ---- sending

    @Test
    void aDueDeliveryIsSignedAndSentWithALinkMadeAtSendTime() throws Exception {
        UUID id = queue();
        Instant before = Instant.now();

        assertThat(deliverDue()).isEqualTo(1);

        Instant after = Instant.now();
        RecordingWebhookTarget.Request sent = target.last();
        assertThat(sent.purpose()).isEqualTo(WebhookTransport.Purpose.DELIVERY);
        assertThat(sent.uri()).hasToString("https://" + HOOKS + "/hook");
        assertThat(sent.signedWith(secret)).isTrue();
        JsonPath payload = JsonPath.from(sent.body());
        assertThat(payload.getString("key")).isEqualTo(KEY);
        assertThat(payload.getString("source")).isEqualTo("scan");
        assertThat(sent.headers()).containsEntry("webhook-id", payload.getString("id"));
        assertThat(Instant.parse(payload.getString("downloadUrlExpiresAt")))
                .isBetween(
                        before.plus(Duration.ofHours(1)).truncatedTo(ChronoUnit.SECONDS),
                        after.plus(Duration.ofHours(1)));
        HttpResponse<String> download = HttpClient.newHttpClient()
                .send(
                        HttpRequest.newBuilder(URI.create(payload.getString("downloadUrl")))
                                .build(),
                        HttpResponse.BodyHandlers.ofString());
        assertThat(download.body()).isEqualTo(CONTENT);

        assertThat(delivery(id))
                .containsEntry("status", "DELIVERED")
                .containsEntry("attempt", 1)
                .containsEntry("last_status_code", 204);
        assertThat(automation()).containsEntry("status", "ACTIVE").containsEntry("last_status_code", 204);
        assertThat(automation().get("last_sent_at")).isNotNull();
        assertThat(deliverDue()).isZero();
    }

    @Test
    void theSentPayloadNamesTheAutomationItIsSentFor() {
        UUID id = queue();
        jdbc.update(
                "update webhook_event set payload = replace(payload, ?, ?)",
                automationId,
                UUID.randomUUID().toString());

        deliverDue();

        assertThat(JsonPath.from(target.last().body()).getString("subscriptionId"))
                .isEqualTo(automationId);
        assertThat(delivery(id)).containsEntry("status", "DELIVERED");
    }

    // ---- failures and retries

    @Test
    void aFailureIsRetriedOnScheduleUnderTheSameIdAndASuccessEndsFailing() {
        UUID id = queue();
        target.answer(503);
        Instant before = Instant.now();

        deliverDue();

        Instant after = Instant.now();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 1);
        assertThat(instant(delivery(id).get("next_attempt_at")))
                .as("a minute, plus up to a fifth")
                .isBetween(before.plusSeconds(60).truncatedTo(ChronoUnit.MILLIS), after.plusSeconds(72));
        assertThat(automation()).containsEntry("status", "FAILING").containsEntry("last_status_code", 503);
        assertThat(automation().get("failing_since")).isNotNull();
        assertThat(deliverDue()).as("not due yet").isZero();

        setOnDelivery(id, "next_attempt_at = ?", Timestamp.from(Instant.now().minusSeconds(1)));
        deliverDue();

        assertThat(delivery(id)).containsEntry("status", "DELIVERED").containsEntry("attempt", 2);
        assertThat(automation()).containsEntry("status", "ACTIVE");
        assertThat(automation().get("failing_since")).isNull();
        List<RecordingWebhookTarget.Request> sent = target.requests();
        assertThat(sent).hasSize(2);
        assertThat(sent.get(1).headers().get("webhook-id"))
                .isEqualTo(sent.get(0).headers().get("webhook-id"));
    }

    @Test
    void theSixthFailedAttemptEndsTheDeliveryAndCountsItMissed() {
        UUID id = queue();
        setOnDelivery(id, "attempt = ?", 5);
        target.answer(500);

        deliverDue();

        assertThat(delivery(id)).containsEntry("status", "DEAD").containsEntry("attempt", 6);
        assertThat(delivery(id).get("next_attempt_at")).isNull();
        assertThat(automation()).containsEntry("missed_events", 1L);
    }

    @Test
    void aRefusalCountsAsAFailedAttempt() {
        UUID id = queue();
        target.refuse("host resolves to a non-public address");

        deliverDue();

        assertThat(delivery(id))
                .containsEntry("status", "PENDING")
                .containsEntry("attempt", 1)
                .containsEntry("last_error", "host resolves to a non-public address");
        assertThat(delivery(id).get("last_status_code")).isNull();
        assertThat(automation()).containsEntry("status", "FAILING");
    }

    @Test
    void aBusyGuardPutsTheDeliveryBackWithoutCountingAnAttempt() {
        UUID id = queue();
        target.busy();
        Instant before = Instant.now();

        deliverDue();

        Instant after = Instant.now();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 0);
        assertThat(instant(delivery(id).get("next_attempt_at")))
                .isBetween(before.plusSeconds(5).truncatedTo(ChronoUnit.MILLIS), after.plusSeconds(5));
        assertThat(automation()).containsEntry("status", "ACTIVE");
        assertThat(automation().get("failing_since")).isNull();
        assertThat(deliverDue()).as("not due yet").isZero();
    }

    enum Unsignable {
        SECRET_UNDECRYPTABLE,
        SECRET_NOT_WHSEC
    }

    @ParameterizedTest
    @CsvSource({"SECRET_UNDECRYPTABLE, 0", "SECRET_NOT_WHSEC, 0", "SECRET_UNDECRYPTABLE, 5"})
    void aDeliveryWeCannotPrepareIsRetriedWithoutBlamingTheApp(Unsignable cause, int attemptsBefore) {
        UUID id = queue();
        setOnDelivery(id, "attempt = ?", attemptsBefore);
        String stored = cause == Unsignable.SECRET_UNDECRYPTABLE
                ? "garbage"
                : encryptor.encrypt(
                        "my-own-target-secret", (String) automation().get("salt"));
        setOnAutomation("secret_encrypted = ?", stored);

        deliverDue();

        assertThat(target.requests()).isEmpty();
        boolean lastAttempt = attemptsBefore + 1 == 6;
        assertThat(delivery(id))
                .containsEntry("status", lastAttempt ? "DEAD" : "PENDING")
                .containsEntry("attempt", attemptsBefore + 1)
                .containsEntry("last_error", NOT_PREPARED);
        assertThat(delivery(id).get("last_status_code")).isNull();
        assertThat(automation())
                .containsEntry("status", "ACTIVE")
                .containsEntry("missed_events", lastAttempt ? 1L : 0L);
        assertThat(automation().get("failing_since")).isNull();
    }

    // ---- turning off

    @Test
    void goneTurnsTheAutomationOffAtOnceAndEndsWhatWasWaiting() {
        UUID first = queue();
        UUID second = queue();
        target.answer(410);

        deliverDue();

        assertThat(target.requests()).hasSize(1);
        assertThat(automation()).containsEntry("status", "DISABLED").containsEntry("missed_events", 2L);
        assertThat(delivery(first)).containsEntry("status", "DEAD").containsEntry("last_status_code", 410);
        assertThat(delivery(second)).containsEntry("status", "DEAD");
        assertThat(jdbc.queryForList(
                        "select actor_type from webhook_activity where subscription_id = ? and action = 'TARGET_GONE'",
                        UUID.fromString(automationId)))
                .singleElement()
                .satisfies(row -> assertThat(row.get("actor_type")).isNull());
        assertThat(notifier.sent()).singleElement().satisfies(sent -> {
            assertThat(sent.userIds()).containsExactly(ownerId);
            assertThat(sent.notification().topic()).isEqualTo("automation.turned_off");
            assertThat(sent.notification().data())
                    .containsEntry("automationId", automationId)
                    .containsEntry("reason", "target_gone");
        });
    }

    @Test
    void threeDaysOfFailuresTurnTheAutomationOffWithOneNotification() {
        UUID id = queue();
        failingSince(Duration.ofDays(3).plusMinutes(1));
        target.answer(500);

        deliverDue();

        assertThat(automation()).containsEntry("status", "DISABLED");
        assertThat(delivery(id)).containsEntry("status", "DEAD");
        assertThat(deliverer.turnOffLongFailing()).isZero();
        assertThat(notifier.sent())
                .singleElement()
                .satisfies(sent -> assertThat(sent.notification().data()).containsEntry("reason", "deliveries_failed"));
        assertThat(jdbc.queryForObject(
                        "select count(*) from webhook_activity where subscription_id = ? and action = 'DELIVERIES_FAILED'",
                        Long.class,
                        UUID.fromString(automationId)))
                .isEqualTo(1);
    }

    @Test
    void housekeepingTurnsOffWhatHasFailedForThreeDaysWithNothingLeftToSend() {
        failingSince(Duration.ofDays(4));

        assertThat(deliverer.turnOffLongFailing()).isEqualTo(1);
        assertThat(deliverer.turnOffLongFailing()).isZero();

        assertThat(automation()).containsEntry("status", "DISABLED");
        assertThat(notifier.sent()).hasSize(1);
    }

    @Test
    void aFailingTurnOffYieldsToARecoveryThatHappenedMeanwhile() {
        failingSince(Duration.ofDays(4));
        List<UUID> found = automations.findIdsFailingSince(
                AutomationStatus.FAILING, Instant.now().minus(Duration.ofDays(3)));
        assertThat(found).containsExactly(UUID.fromString(automationId));
        // Since that read, a delivery succeeded and a new failure began.
        failingSince(Duration.ofSeconds(10));

        assertThat(deliverer.turnOff(found.getFirst(), ActivityAction.DELIVERIES_FAILED))
                .isFalse();

        assertThat(automation()).containsEntry("status", "FAILING");
        assertThat(notifier.sent()).isEmpty();
    }

    // ---- what is held back or not sent

    @Test
    void nothingIsSentToAnAddressTheUserNoLongerApproves() {
        UUID id = queue();
        jdbc.update("delete from webhook_trusted_host");

        deliverDue();

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 0);

        // Approving it again sends what waited.
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", HOOKS, "confirmation", HOOKS))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(201);
        assertThat(deliverDue()).isEqualTo(1);
        assertThat(delivery(id)).containsEntry("status", "DELIVERED");
    }

    @Test
    void anAddressRemovedAfterTheClaimHoldsTheDeliveryBack() {
        UUID id = queue();
        DeliveryLease lease = leaseOne();
        jdbc.update("delete from webhook_trusted_host");

        deliverer.deliver(lease);

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 0);
    }

    @Test
    void aPausedAutomationsDeliveriesWaitForIt() {
        UUID id = queue();
        as(session).post("/api/webhooks/{id}/pause", automationId).then().statusCode(200);

        assertThat(deliverDue()).isZero();

        as(session).post("/api/webhooks/{id}/resume", automationId).then().statusCode(200);
        assertThat(deliverDue()).isEqualTo(1);
        assertThat(delivery(id)).containsEntry("status", "DELIVERED");
    }

    @Test
    void anAutomationPausedAfterTheClaimHoldsTheDeliveryBack() {
        UUID id = queue();
        DeliveryLease lease = leaseOne();
        as(session).post("/api/webhooks/{id}/pause", automationId).then().statusCode(200);

        deliverer.deliver(lease);

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 0);
    }

    @Test
    void nothingIsSentOnceTheConnectionIsGone() {
        UUID id = queue();
        s3ConnectionRepository.deleteById(connectionId);

        deliverDue();

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id))
                .containsEntry("status", "DEAD")
                .containsEntry("last_error", "Not sent: the automation can no longer reach its folder.");
    }

    @Test
    void aFileTheAutomationNoLongerWatchesIsNotSent() {
        UUID id = queue();
        setOnAutomation("glob = ?", "*.csv");

        deliverDue();

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id))
                .containsEntry("status", "DEAD")
                .containsEntry("last_error", "Not sent: the automation now watches another folder.");
    }

    // ---- claiming and leases

    @Test
    void oneHostsBacklogDoesNotHoldBackAnotherHostsDelivery() {
        String other = create(OTHER_HOOKS).getString("automation.id");
        for (int i = 0; i < 70; i++) {
            queue();
        }
        UUID waiting = queue(other);
        PerHostSlots fourPerHost = new PerHostSlots(4);

        DeliveryLeases taken = deliverer.claim(16, fourPerHost);

        // 70 older deliveries to one host fill more than a round of candidates (16 slots x 4);
        // the other host's newer one is still reached.
        assertThat(taken.leases().stream().map(DeliveryLease::deliveryId)).contains(waiting);
        assertThat(taken.leases()).hasSize(5);
        assertThat(taken.moreDue()).isTrue();

        DeliveryLeases whileFull = deliverer.claim(16, fourPerHost);
        assertThat(whileFull.leases()).isEmpty();
        assertThat(whileFull.moreDue())
                .as("a full host claims again as its sends finish")
                .isTrue();
    }

    @Test
    void aClaimThatTookEverythingDueSaysSo() {
        queue();

        assertThat(deliverer.claim(16, unlimited()).moreDue()).isFalse();
    }

    @Test
    void twoWorkersNeverClaimTheSameDelivery() throws Exception {
        for (int i = 0; i < 20; i++) {
            queue();
        }
        CountDownLatch start = new CountDownLatch(1);
        Callable<List<DeliveryLease>> worker = () -> {
            start.await();
            return deliverer.claim(20, unlimited()).leases();
        };
        List<DeliveryLease> all = new ArrayList<>();
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<List<DeliveryLease>> first = pool.submit(worker);
            Future<List<DeliveryLease>> second = pool.submit(worker);
            start.countDown();
            all.addAll(first.get());
            all.addAll(second.get());
        }

        assertThat(all).hasSize(20);
        assertThat(all.stream().map(DeliveryLease::deliveryId).distinct()).hasSize(20);
    }

    @Test
    void aWorkerThatLostItsLeaseBeforeSendingSendsNothing() {
        UUID id = queue();
        DeliveryLease lease = leaseOne();
        // The lease ran out and another worker took the delivery over.
        setOnDelivery(id, "next_attempt_at = ?", Timestamp.from(Instant.now()));

        deliverer.deliver(lease);

        assertThat(target.requests()).isEmpty();
        assertThat(delivery(id)).containsEntry("status", "PENDING").containsEntry("attempt", 0);
    }

    @Test
    void aWorkerThatLostItsLeaseWhileSendingRecordsNothing() {
        UUID id = queue();
        DeliveryLease lease = leaseOne();
        Timestamp takenOver = Timestamp.from(Instant.now().plusSeconds(600).truncatedTo(ChronoUnit.MILLIS));
        target.beforeNextAnswer(() -> setOnDelivery(id, "next_attempt_at = ?", takenOver));
        target.answer(500);

        deliverer.deliver(lease);

        assertThat(target.requests()).hasSize(1);
        assertThat(delivery(id))
                .containsEntry("status", "PENDING")
                .containsEntry("attempt", 0)
                .containsEntry("next_attempt_at", takenOver);
        assertThat(automation()).containsEntry("status", "ACTIVE");
    }

    // ---- housekeeping

    @Test
    void purgeAgesADeliveryByWhenItFinishedNotWhenItWasQueued() {
        UUID finishedToday = queue();
        String event = (String) delivery(finishedToday).get("event_id");
        Timestamp eightDaysAgo = Timestamp.from(Instant.now().minus(Duration.ofDays(8)));
        // Waited 8 days behind a pause, then was sent an hour ago.
        setOnDelivery(finishedToday, "created_at = ?", eightDaysAgo);
        jdbc.update("update webhook_event set created_at = ? where id = ?", eightDaysAgo, event);
        jdbc.update(
                "update webhook_delivery set status = 'DELIVERED', last_attempt_at = ? where id = ?",
                Timestamp.from(Instant.now().minus(Duration.ofHours(1))),
                finishedToday);

        deliverer.purge(Duration.ofDays(7));

        assertThat(deliveries.findById(finishedToday)).isPresent();
        assertThat(events.findById(event)).isPresent();
    }

    @Test
    void purgeDeletesFinishedDeliveriesAndTheirEventsPastRetentionButKeepsWhatWaits() {
        UUID old = queue();
        UUID waiting = queue();
        UUID recent = queue();
        String oldEvent = (String) delivery(old).get("event_id");
        String waitingEvent = (String) delivery(waiting).get("event_id");
        Timestamp eightDaysAgo = Timestamp.from(Instant.now().minus(Duration.ofDays(8)));
        setOnDelivery(old, "status = ?", "DELIVERED");
        for (UUID id : List.of(old, waiting)) {
            setOnDelivery(id, "created_at = ?", eightDaysAgo);
            jdbc.update(
                    "update webhook_event set created_at = ? where id = (select event_id from webhook_delivery where id = ?)",
                    eightDaysAgo,
                    id);
        }

        deliverer.purge(Duration.ofDays(7));

        assertThat(deliveries.findById(old)).isEmpty();
        assertThat(events.findById(oldEvent)).isEmpty();
        assertThat(deliveries.findById(waiting))
                .as("its automation may be paused")
                .isPresent();
        assertThat(events.findById(waitingEvent)).isPresent();
        assertThat(deliveries.findById(recent)).isPresent();
    }
}
