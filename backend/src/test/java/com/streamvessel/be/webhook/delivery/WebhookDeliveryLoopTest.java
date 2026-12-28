package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLease;
import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLeases;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class WebhookDeliveryLoopTest {

    private static final Instant NOW = Instant.parse("2026-11-08T12:00:00Z");
    private static final Duration RETENTION = Duration.ofDays(7);
    private static final DeliveryLeases NOTHING = new DeliveryLeases(List.of(), false);

    private final WebhookDeliverer deliverer = mock(WebhookDeliverer.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    /** Two sends at once, one per host. */
    private final WebhookDeliveryLoop loop =
            new WebhookDeliveryLoop(deliverer, meters, Clock.fixed(NOW, ZoneOffset.UTC), 2, 1, RETENTION);

    @AfterEach
    void stop() {
        loop.stop();
    }

    private static DeliveryLease leaseTo(String host) {
        return new DeliveryLease(UUID.randomUUID(), host, NOW);
    }

    @Test
    void aPollSendsEveryClaimedDeliveryAndOffersEveryFreeSlot() {
        DeliveryLease first = leaseTo("a.test");
        DeliveryLease second = leaseTo("b.test");
        when(deliverer.claim(anyInt(), any())).thenReturn(new DeliveryLeases(List.of(first, second), false));

        loop.poll();

        verify(deliverer).claim(eq(2), any());
        verify(deliverer, timeout(5_000)).deliver(first);
        verify(deliverer, timeout(5_000)).deliver(second);
    }

    @Test
    void aFinishedSendClaimsAgainWhenTheClaimLeftDeliveriesDue() {
        DeliveryLease first = leaseTo("a.test");
        DeliveryLease next = leaseTo("a.test");
        when(deliverer.claim(anyInt(), any()))
                .thenReturn(new DeliveryLeases(List.of(first), true))
                .thenReturn(new DeliveryLeases(List.of(next), false))
                .thenReturn(NOTHING);

        loop.poll();

        verify(deliverer, timeout(5_000)).deliver(next);
    }

    @Test
    void aClaimThatTookEverythingDueWaitsForThePoll() {
        when(deliverer.claim(anyInt(), any())).thenReturn(new DeliveryLeases(List.of(leaseTo("a.test")), false));

        loop.poll();
        // Waits for the send, and for any claim the send would have started.
        loop.stop();

        verify(deliverer, times(1)).claim(anyInt(), any());
    }

    @Test
    void aSendThatThrowsGivesBackItsSlotAndItsHostsSlot() {
        DeliveryLease failing = leaseTo("a.test");
        when(deliverer.claim(anyInt(), any()))
                .thenReturn(new DeliveryLeases(List.of(failing), true))
                .thenReturn(NOTHING);
        doThrow(new IllegalStateException("boom")).when(deliverer).deliver(failing);

        loop.poll();

        ArgumentCaptor<PerHostSlots> hostSlots = ArgumentCaptor.forClass(PerHostSlots.class);
        // The claim after the failed send asks for both slots again.
        verify(deliverer, timeout(5_000).times(2)).claim(eq(2), hostSlots.capture());
        assertThat(hostSlots.getValue().full()).isEmpty();
    }

    @Test
    void aDrainAskedForDuringAClaimIsNotLost() throws Exception {
        CountDownLatch claiming = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        when(deliverer.claim(anyInt(), any()))
                .thenAnswer(call -> {
                    claiming.countDown();
                    release.await(5, TimeUnit.SECONDS);
                    return NOTHING;
                })
                .thenReturn(NOTHING);
        Thread first = Thread.ofVirtual().start(loop::poll);
        assertThat(claiming.await(5, TimeUnit.SECONDS)).isTrue();

        loop.poll();
        release.countDown();
        first.join();

        verify(deliverer, times(2)).claim(anyInt(), any());
    }

    @Test
    void afterShutdownAClaimedDeliveryGivesItsSlotsBack() {
        loop.stop();
        when(deliverer.claim(anyInt(), any())).thenReturn(new DeliveryLeases(List.of(leaseTo("a.test")), false));

        loop.poll();
        loop.poll();

        verify(deliverer, never()).deliver(any());
        ArgumentCaptor<Integer> free = ArgumentCaptor.forClass(Integer.class);
        ArgumentCaptor<PerHostSlots> hostSlots = ArgumentCaptor.forClass(PerHostSlots.class);
        verify(deliverer, times(2)).claim(free.capture(), hostSlots.capture());
        assertThat(free.getAllValues()).containsExactly(2, 2);
        assertThat(hostSlots.getValue().full()).isEmpty();
    }

    @Test
    void thePollCountsTheBacklogAndAFailedCountStillClaims() {
        when(deliverer.backlog()).thenReturn(7L);
        when(deliverer.claim(anyInt(), any())).thenReturn(NOTHING);

        loop.poll();

        assertThat(meters.get("automations.delivery.backlog").gauge().value()).isEqualTo(7);

        WebhookDeliveryLoop failingCount =
                new WebhookDeliveryLoop(deliverer, meters, Clock.fixed(NOW, ZoneOffset.UTC), 2, 1, RETENTION);
        when(deliverer.backlog()).thenThrow(new IllegalStateException("no database"));
        failingCount.poll();
        failingCount.stop();
        verify(deliverer, times(2)).claim(anyInt(), any());
    }

    @Test
    void housekeepingPurgesEvenWhenTheTurnOffFails() {
        when(deliverer.turnOffLongFailing()).thenThrow(new IllegalStateException("no database"));

        loop.housekeeping();

        verify(deliverer).purge(RETENTION);
    }
}
