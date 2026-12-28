package com.streamvessel.be.webhook.check;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.service.storage.changes.ChangeDetector;
import com.streamvessel.be.service.storage.changes.SeenCodec;
import com.streamvessel.be.webhook.TestAutomations;
import com.streamvessel.be.webhook.WebhookActivityRepository;
import com.streamvessel.be.webhook.WebhookDelivery;
import com.streamvessel.be.webhook.WebhookDeliveryRepository;
import com.streamvessel.be.webhook.WebhookEventRepository;
import com.streamvessel.be.webhook.WebhookSubscription;
import com.streamvessel.be.webhook.WebhookSubscriptionRepository;
import com.streamvessel.be.webhook.WebhookTokenCleanup;
import com.streamvessel.be.webhook.WebhookTrustedHost;
import com.streamvessel.be.webhook.WebhookTrustedHostRepository;
import com.streamvessel.be.webhook.check.WatchedFolderRepository.SaveResult;
import com.streamvessel.be.webhook.delivery.ObjectCreatedEvent;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Against real PostgreSQL: SKIP LOCKED and the "taken until" mark, the discard of a check whose
 * automation changed, and that events, deliveries and the watch's place are written together or not
 * at all.
 */
@SpringBootTest(
        classes = StreamVesselApplication.class,
        properties = {
            "app.automations.enabled=true",
            "app.automations.check.enabled=true",
            // The loop never polls during the tests: its first poll waits one interval.
            "app.automations.check.poll-interval=1000d",
            "app.automations.check.max-waiting-deliveries=3"
        })
@ActiveProfiles("flyway-it")
class FolderCheckIT extends AbstractPostgresIT {

    private static final Instant NOW = Instant.now().truncatedTo(ChronoUnit.MILLIS);
    private static final String HOST = "n8n.example.test";

    @Autowired
    private WatchedFolderRepository watchedFolders;

    @Autowired
    private WebhookSubscriptionRepository subscriptions;

    @Autowired
    private WebhookEventRepository events;

    @Autowired
    private WebhookDeliveryRepository deliveries;

    @Autowired
    private WebhookActivityRepository activities;

    @Autowired
    private WebhookTokenCleanup tokenCleanup;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private TransactionTemplate transactions;

    @Autowired
    private WebhookTrustedHostRepository trustedHosts;

    @BeforeEach
    void clean() {
        deliveries.deleteAll();
        events.deleteAll();
        activities.deleteAll();
        subscriptions.deleteAll();
        trustedHosts.deleteAll();
        approve(HOST);
    }

    @Test
    void twoWorkersNeverTakeTheSameAutomation() throws Exception {
        for (int i = 0; i < 20; i++) {
            dueAutomation();
        }
        CountDownLatch start = new CountDownLatch(1);
        List<Future<List<WatchedFolder>>> takes = new ArrayList<>();
        try (ExecutorService pool = Executors.newFixedThreadPool(4)) {
            for (int i = 0; i < 4; i++) {
                takes.add(pool.submit(() -> {
                    start.await();
                    return watchedFolders.takeDueChecks(20, NOW);
                }));
            }
            start.countDown();
            List<UUID> taken = new ArrayList<>();
            for (Future<List<WatchedFolder>> take : takes) {
                take.get().forEach(folder -> taken.add(folder.automationId()));
            }
            assertThat(taken).hasSize(20).doesNotHaveDuplicates();
        }
    }

    @Test
    void takingSkipsAnAutomationLockedElsewhereInsteadOfWaiting() throws Exception {
        dueAutomation();
        dueAutomation();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try (ExecutorService pool = Executors.newSingleThreadExecutor()) {
            Future<UUID> holder = pool.submit(() -> transactions.execute(status -> {
                UUID id = subscriptions
                        .lockDueChecks(NOW, PageRequest.of(0, 1))
                        .getFirst()
                        .getId();
                locked.countDown();
                await(release);
                return id;
            }));
            assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
            List<WatchedFolder> taken;
            try {
                taken = assertTimeoutPreemptively(Duration.ofSeconds(10), () -> watchedFolders.takeDueChecks(5, NOW));
            } finally {
                release.countDown();
            }
            assertThat(taken)
                    .extracting(WatchedFolder::automationId)
                    .singleElement()
                    .isNotEqualTo(holder.get());
        }
    }

    @Test
    void aTakenAutomationIsNotTakenAgainUntilItsMarkRunsOut() {
        WebhookSubscription automation = dueAutomation();

        assertThat(watchedFolders.takeDueChecks(5, NOW))
                .extracting(WatchedFolder::automationId)
                .containsExactly(automation.getId());
        assertThat(watchedFolders.takeDueChecks(5, NOW.plusSeconds(1))).isEmpty();
        assertThat(watchedFolders.takeDueChecks(5, NOW.plus(Duration.ofMinutes(16))))
                .extracting(WatchedFolder::automationId)
                .containsExactly(automation.getId());
    }

    @Test
    void onlyDueCheckedAutomationsAreTaken() {
        WebhookSubscription due = dueAutomation();
        WebhookSubscription paused = dueAutomation();
        paused.setStatus(AutomationStatus.PAUSED);
        subscriptions.save(paused);
        WebhookSubscription later = dueAutomation();
        later.setNextCheckAt(NOW.plus(Duration.ofMinutes(1)));
        subscriptions.save(later);
        WebhookSubscription failing = dueAutomation();
        failing.setStatus(AutomationStatus.FAILING);
        subscriptions.save(failing);

        assertThat(watchedFolders.takeDueChecks(10, NOW))
                .extracting(WatchedFolder::automationId)
                .containsExactlyInAnyOrder(due.getId(), failing.getId());
    }

    @Test
    void anAutomationOnAnUnapprovedHostIsNotTaken() {
        WebhookSubscription waiting = TestAutomations.watching(1L, "unapproved.example.test", NOW);
        subscriptions.save(waiting);

        assertThat(watchedFolders.takeDueChecks(5, NOW)).isEmpty();
    }

    @Test
    void newFilesAndTheWatchsPlaceAreWrittenTogether() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        Instant floor = NOW.minus(Duration.ofMinutes(20));
        List<ChangeDetector.Seen> seen = List.of(new ChangeDetector.Seen(42L, NOW.minus(Duration.ofMinutes(5))));

        SaveResult result = watchedFolders.saveNewFiles(
                folder, new ChangeDetector.Result(List.of(file("in/a.pdf"), file("in/b.pdf")), floor, seen), NOW);

        assertThat(result).isEqualTo(SaveResult.SAVED);
        WebhookSubscription after = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(after.getScanFloor()).isEqualTo(floor);
        assertThat(SeenCodec.unpack(after.getScanSeen())).isEqualTo(seen);
        assertThat(after.getLastCheckedAt()).isEqualTo(NOW);
        assertThat(after.getNextCheckAt()).isEqualTo(NOW.plusSeconds(300));
        assertThat(after.getTakenUntil()).isNull();

        List<WebhookDelivery> queued = deliveries.findAll();
        assertThat(queued).hasSize(2).allSatisfy(d -> {
            assertThat(d.getStatus()).isEqualTo(DeliveryStatus.PENDING);
            assertThat(d.getSubscriptionId()).isEqualTo(automation.getId());
            assertThat(d.getNextAttemptAt()).isEqualTo(NOW);
        });
        assertThat(events.findAll()).hasSize(2).allSatisfy(e -> {
            ObjectCreatedEvent payload = ObjectCreatedEvent.fromJson(e.getPayload());
            assertThat(payload.id()).isEqualTo(e.getId());
            assertThat(payload.key()).isEqualTo(e.getObjectKey());
            assertThat(payload.subscriptionId()).isEqualTo(automation.getId());
            assertThat(e.getType()).isEqualTo("object.created");
        });
    }

    @Test
    void aWriteBackThatFailsLeavesNothingBehind() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        // The automation's own update is the last write of a save: failing it must take back the
        // events and deliveries written before it.
        jdbc.execute(
                "create function fail_update() returns trigger language plpgsql as $$ begin raise exception 'update refused'; end $$");
        jdbc.execute("create trigger fail_update before update on webhook_subscription"
                + " for each row execute function fail_update()");
        try {
            assertThatThrownBy(() -> watchedFolders.saveNewFiles(folder, found(file("in/a.pdf")), NOW))
                    .isInstanceOf(RuntimeException.class);
        } finally {
            jdbc.execute("drop trigger fail_update on webhook_subscription");
            jdbc.execute("drop function fail_update()");
        }

        assertThat(events.count()).isZero();
        assertThat(deliveries.count()).isZero();
        WebhookSubscription after = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(after.getScanFloor()).isNull();
        assertThat(after.getLastCheckedAt()).isNull();
    }

    @Test
    void aCheckSurvivesAnUnrelatedWriteToItsAutomation() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        WebhookSubscription renamed = subscriptions.findById(automation.getId()).orElseThrow();
        renamed.setName("renamed");
        renamed.setLastSentAt(NOW);
        subscriptions.save(renamed);

        SaveResult result = watchedFolders.saveNewFiles(folder, found(file("in/a.pdf")), NOW);

        assertThat(result).isEqualTo(SaveResult.SAVED);
    }

    @Test
    void whenTwoWorkersCheckTheSameAutomationOnlyTheFirstSaveCounts() {
        dueAutomation();
        WatchedFolder slow = watchedFolders.takeDueChecks(1, NOW).getFirst();
        WatchedFolder retaken = watchedFolders
                .takeDueChecks(1, NOW.plus(Duration.ofMinutes(16)))
                .getFirst();

        assertThat(watchedFolders.saveNewFiles(retaken, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.SAVED);
        assertThat(watchedFolders.saveNewFiles(slow, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.DISCARDED);
        assertThat(events.count()).isEqualTo(1);
    }

    @Test
    void aCheckThatOutlivesItsTakenTimeStillSaves() {
        dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        Instant muchLater = NOW.plus(Duration.ofMinutes(30));

        assertThat(watchedFolders.saveNewFiles(folder, found(file("in/a.pdf")), muchLater))
                .isEqualTo(SaveResult.SAVED);
    }

    @Test
    void aCheckIsDiscardedWhenWhatIsWatchedChangedDuringIt() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        WebhookSubscription edited = subscriptions.findById(automation.getId()).orElseThrow();
        edited.setPrefix("other/");
        edited.setWatchRevision(edited.getWatchRevision() + 1); // what restartWatch does
        subscriptions.save(edited);

        assertThat(watchedFolders.saveNewFiles(folder, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.DISCARDED);
        assertThat(events.count()).isZero();
    }

    @Test
    void aCheckIsDiscardedWhenItsAddressIsRemovedDuringIt() {
        dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        trustedHosts.deleteAll();

        assertThat(watchedFolders.saveNewFiles(folder, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.DISCARDED);
        assertThat(deliveries.count()).isZero();
    }

    @Test
    void pausedAndResumedDuringACheckOnlyOneOfTheTwoChecksSaves() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder beforePause = watchedFolders.takeDueChecks(1, NOW).getFirst();
        WebhookSubscription resumed = subscriptions.findById(automation.getId()).orElseThrow();
        resumed.setTakenUntil(null); // what resume does, so the next check need not wait for the mark
        subscriptions.save(resumed);
        WatchedFolder afterResume = watchedFolders.takeDueChecks(1, NOW).getFirst();

        assertThat(watchedFolders.saveNewFiles(afterResume, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.SAVED);
        assertThat(watchedFolders.saveNewFiles(beforePause, found(file("in/a.pdf")), NOW))
                .isEqualTo(SaveResult.DISCARDED);
        assertThat(events.count()).isEqualTo(1);
    }

    @Test
    void aCheckOfAPausedAutomationIsDiscarded() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        WebhookSubscription paused = subscriptions.findById(automation.getId()).orElseThrow();
        paused.setStatus(AutomationStatus.PAUSED);
        subscriptions.save(paused);

        assertThat(watchedFolders.saveTooLarge(folder, NOW)).isEqualTo(SaveResult.DISCARDED);
        WebhookSubscription after = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(after.getStatus()).isEqualTo(AutomationStatus.PAUSED);
    }

    @Test
    void pastTheBacklogCapNewFilesCountAsMissed() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();
        List<S3ObjectBrief> files =
                IntStream.range(0, 5).mapToObj(i -> file("in/" + i)).toList();

        SaveResult result = watchedFolders.saveNewFiles(folder, new ChangeDetector.Result(files, NOW, List.of()), NOW);

        assertThat(result).isEqualTo(SaveResult.SAVED);
        assertThat(deliveries.count()).isEqualTo(3);
        assertThat(subscriptions.findById(automation.getId()).orElseThrow().getMissedEvents())
                .isEqualTo(2);

        // The cap counts pending deliveries already there.
        WebhookSubscription again = subscriptions.findById(automation.getId()).orElseThrow();
        again.setNextCheckAt(NOW);
        subscriptions.save(again);
        WatchedFolder next = watchedFolders.takeDueChecks(1, NOW).getFirst();
        assertThat(watchedFolders.saveNewFiles(next, found(file("in/9")), NOW)).isEqualTo(SaveResult.SAVED);
        assertThat(subscriptions.findById(automation.getId()).orElseThrow().getMissedEvents())
                .isEqualTo(3);
    }

    @Test
    void aTooLargeFolderStopsChecksAndSaysSo() {
        WebhookSubscription automation = dueAutomation();
        WatchedFolder folder = watchedFolders.takeDueChecks(1, NOW).getFirst();

        assertThat(watchedFolders.saveTooLarge(folder, NOW)).isEqualTo(SaveResult.TURNED_OFF);

        assertTurnedOff(automation, AutomationStatus.TOO_LARGE, ActivityAction.TOO_LARGE);
        assertThat(watchedFolders.takeDueChecks(1, NOW.plus(Duration.ofDays(1))))
                .isEmpty();
        // Nothing was listed, so nothing is remembered: after a resume the next check is again a
        // first check and sends nothing.
        WebhookSubscription after = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(after.getLastCheckedAt()).isEqualTo(NOW);
        assertThat(WatchedFolder.of(after).isFirstCheck()).isTrue();
    }

    @Test
    void deletingAnAutomationTakesItsQueuedEventsAndDeliveriesWithIt() {
        WebhookSubscription automation = dueAutomation();
        watchedFolders.saveNewFiles(watchedFolders.takeDueChecks(1, NOW).getFirst(), found(file("in/a.pdf")), NOW);

        tokenCleanup.deleteAll(List.of(automation.getId()));

        assertThat(subscriptions.count()).isZero();
        assertThat(deliveries.count()).isZero();
        assertThat(events.count()).isZero();
    }

    @Test
    void failedChecksBackOffThenTurnTheAutomationOff() {
        WebhookSubscription automation = dueAutomation();

        assertThat(watchedFolders.saveFailure(
                        watchedFolders.takeDueChecks(1, NOW).getFirst(), "AccessDenied", NOW))
                .isEqualTo(SaveResult.SAVED);
        WebhookSubscription once = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(once.getNextCheckAt()).isEqualTo(NOW.plus(Duration.ofMinutes(1)));
        assertThat(once.getCheckFailures()).isEqualTo(1);
        assertThat(once.getCheckError()).isEqualTo("AccessDenied");
        assertThat(once.getTakenUntil()).isNull();

        Instant second = NOW.plus(Duration.ofMinutes(1));
        watchedFolders.saveFailure(watchedFolders.takeDueChecks(1, second).getFirst(), "AccessDenied", second);
        assertThat(subscriptions.findById(automation.getId()).orElseThrow().getNextCheckAt())
                .isEqualTo(second.plus(Duration.ofMinutes(5)));

        Instant threeDays = NOW.plus(Duration.ofDays(3));
        assertThat(watchedFolders.saveFailure(
                        watchedFolders.takeDueChecks(1, threeDays).getFirst(), "StorageUnreachable", threeDays))
                .isEqualTo(SaveResult.TURNED_OFF);
        assertTurnedOff(automation, AutomationStatus.DISABLED, ActivityAction.CHECKS_FAILED);
    }

    @Test
    void aCheckThatListsClearsEarlierFailures() {
        WebhookSubscription automation = dueAutomation();
        watchedFolders.saveFailure(watchedFolders.takeDueChecks(1, NOW).getFirst(), "AccessDenied", NOW);
        Instant later = NOW.plus(Duration.ofMinutes(1));

        watchedFolders.saveNewFiles(
                watchedFolders.takeDueChecks(1, later).getFirst(),
                new ChangeDetector.Result(List.of(), null, List.of()),
                later);

        WebhookSubscription after = subscriptions.findById(automation.getId()).orElseThrow();
        assertThat(after.getCheckFailures()).isZero();
        assertThat(after.getCheckFailingSince()).isNull();
        assertThat(after.getCheckError()).isNull();
    }

    @Test
    void lostAccessTurnsTheAutomationOff() {
        WebhookSubscription automation = dueAutomation();

        assertThat(watchedFolders.saveAccessLost(
                        watchedFolders.takeDueChecks(1, NOW).getFirst(), NOW))
                .isEqualTo(SaveResult.TURNED_OFF);

        assertTurnedOff(automation, AutomationStatus.DISABLED, ActivityAction.ACCESS_LOST);
    }

    @Test
    void theOldestDueCheckIsReportedForTheLagMetric() {
        WebhookSubscription automation = dueAutomation();
        automation.setNextCheckAt(NOW.minus(Duration.ofMinutes(3)));
        subscriptions.save(automation);
        dueAutomation();

        assertThat(watchedFolders.oldestWaitingSince(NOW)).isEqualTo(NOW.minus(Duration.ofMinutes(3)));
        watchedFolders.takeDueChecks(5, NOW);
        assertThat(watchedFolders.oldestWaitingSince(NOW)).isNull();
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private WebhookSubscription dueAutomation() {
        return subscriptions.save(TestAutomations.watching(1L, HOST, NOW));
    }

    private void approve(String host) {
        WebhookTrustedHost row = new WebhookTrustedHost();
        row.setUserId(1L);
        row.setHost(host);
        row.setApprovedAt(NOW);
        trustedHosts.save(row);
    }

    private void assertTurnedOff(WebhookSubscription automation, AutomationStatus status, ActivityAction why) {
        assertThat(subscriptions.findById(automation.getId()).orElseThrow().getStatus())
                .isEqualTo(status);
        assertThat(activities.findAll()).singleElement().satisfies(row -> {
            assertThat(row.getAction()).isEqualTo(why);
            assertThat(row.getActorType()).isNull();
        });
    }

    private static ChangeDetector.Result found(S3ObjectBrief... files) {
        return new ChangeDetector.Result(List.of(files), NOW, List.of());
    }

    private static S3ObjectBrief file(String key) {
        return new S3ObjectBrief("media", key, 10L, Date.from(NOW.minus(Duration.ofMinutes(1))));
    }
}
