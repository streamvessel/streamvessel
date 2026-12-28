package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A user's change while a folder check is saving to the same automation, against real PostgreSQL:
 * the change waits for the save to commit and then applies, instead of failing as stale or leaving
 * the save's rows behind.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class AutomationChangeDuringCheckIT extends AbstractPostgresIT {

    private static final long USER_ID = 4242L;
    private static final String HOST = "n8n.example.test";

    @Autowired
    private WebhookSubscriptionService service;

    @Autowired
    private WebhookSubscriptionRepository subscriptions;

    @Autowired
    private WebhookTrustedHostRepository trustedHosts;

    @Autowired
    private WebhookActivityRepository activities;

    @Autowired
    private WebhookDeliveryRepository deliveries;

    @Autowired
    private WebhookTokenCleanup cleanup;

    @Autowired
    private AddressApprovals addressApprovals;

    @Autowired
    private TransactionTemplate transactions;

    @BeforeEach
    void clean() {
        deliveries.deleteAll();
        activities.deleteAll();
        subscriptions.deleteAll();
        trustedHosts.deleteAll();
    }

    @Test
    void pausingWhileACheckIsSavingWaitsForTheSaveAndThenPauses() throws Exception {
        UUID id = automation();
        CountDownLatch saveHoldsTheRow = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            // What a folder check's save does: lock the row, change it, take a while, commit.
            Future<?> save = threads.submit(() -> transactions.executeWithoutResult(status -> {
                WebhookSubscription row =
                        subscriptions.findByIdAndUserIdAndLock(id, USER_ID).orElseThrow();
                row.setLastCheckedAt(Instant.now());
                saveHoldsTheRow.countDown();
                sleep(1_000);
            }));
            assertThat(saveHoldsTheRow.await(5, TimeUnit.SECONDS)).isTrue();

            Future<?> pause = threads.submit(() -> service.pause(webSession(), id));

            save.get(10, TimeUnit.SECONDS);
            pause.get(10, TimeUnit.SECONDS); // throws if the pause failed
        }

        WebhookSubscription after = subscriptions.findById(id).orElseThrow();
        assertThat(after.getStatus()).isEqualTo(AutomationStatus.PAUSED);
        assertThat(after.getLastCheckedAt()).isNotNull();
    }

    @Test
    void deletingWhileACheckIsSavingLeavesNoRowsBehind() throws Exception {
        UUID id = automation();
        CountDownLatch saveHoldsTheRow = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            // A save that queues a delivery: the delete must wait and take it too.
            Future<?> save = threads.submit(() -> transactions.executeWithoutResult(status -> {
                subscriptions.findByIdAndUserIdAndLock(id, USER_ID).orElseThrow();
                deliveries.save(delivery(id));
                saveHoldsTheRow.countDown();
                sleep(1_000);
            }));
            assertThat(saveHoldsTheRow.await(5, TimeUnit.SECONDS)).isTrue();

            Future<?> delete = threads.submit(() -> service.delete(webSession(), id));

            save.get(10, TimeUnit.SECONDS);
            delete.get(10, TimeUnit.SECONDS);
        }

        assertThat(subscriptions.findById(id)).isEmpty();
        assertThat(deliveries.count()).isZero();
    }

    /** Two token deletes sharing an automation, while checks save to them, all finish and leave nothing. */
    @Test
    void overlappingDeletesWhileChecksSaveAllFinish() throws Exception {
        UUID first = automation();
        UUID shared = automation(false);
        UUID last = automation(false);
        CountDownLatch savesHoldTheirRows = new CountDownLatch(2);
        try (ExecutorService threads = Executors.newFixedThreadPool(4)) {
            List<Future<?>> all = new ArrayList<>();
            for (UUID saving : List.of(shared, last)) {
                all.add(threads.submit(() -> transactions.executeWithoutResult(status -> {
                    subscriptions.findByIdAndUserIdAndLock(saving, USER_ID).orElseThrow();
                    deliveries.save(delivery(saving));
                    savesHoldTheirRows.countDown();
                    sleep(500);
                })));
            }
            assertThat(savesHoldTheirRows.await(5, TimeUnit.SECONDS)).isTrue();
            all.add(threads.submit(() -> cleanup.deleteAll(List.of(first, shared))));
            all.add(threads.submit(() -> cleanup.deleteAll(List.of(last, shared))));

            for (Future<?> each : all) {
                each.get(10, TimeUnit.SECONDS);
            }
        }

        assertThat(subscriptions.count()).isZero();
        assertThat(deliveries.count()).isZero();
    }

    @Test
    void approvingAnAddressTwiceKeepsOneApproval() {
        WebhookTrustedHost first = addressApprovals.approve(USER_ID, "twice.example.test", Instant.now());
        WebhookTrustedHost second = addressApprovals.approve(USER_ID, "twice.example.test", Instant.now());

        assertThat(second.getId()).isEqualTo(first.getId());
        assertThat(trustedHosts.count()).isEqualTo(1);
    }

    private static WebhookDelivery delivery(UUID automationId) {
        WebhookDelivery delivery = new WebhookDelivery();
        delivery.setEventId("evt_test");
        delivery.setSubscriptionId(automationId);
        delivery.setStatus(DeliveryStatus.PENDING);
        delivery.setNextAttemptAt(Instant.now());
        delivery.setCreatedAt(Instant.now());
        return delivery;
    }

    private UUID automation() {
        return automation(true);
    }

    private UUID automation(boolean approveTheHost) {
        if (approveTheHost) {
            WebhookTrustedHost host = new WebhookTrustedHost();
            host.setUserId(USER_ID);
            host.setHost(HOST);
            host.setApprovedAt(Instant.now());
            trustedHosts.save(host);
        }

        WebhookSubscription automation = TestAutomations.watching(USER_ID, HOST, Instant.now());
        automation.setNextCheckAt(Instant.now().plus(1, ChronoUnit.HOURS));
        return subscriptions.save(automation).getId();
    }

    private static WebhookCaller webSession() {
        User user = new User();
        user.setId(USER_ID);
        return WebhookCaller.webSession(user);
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
