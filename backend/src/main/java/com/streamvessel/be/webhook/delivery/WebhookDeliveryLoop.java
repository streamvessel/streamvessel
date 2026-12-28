package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLease;
import com.streamvessel.be.webhook.delivery.WebhookDeliverer.DeliveryLeases;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Keeps up to {@code app.automations.delivery.max-concurrent} sends in flight on virtual threads,
 * at most {@code per-host} to one target host. It claims on the schedule and again whenever a
 * send finishes while more was due, so a backlog drains at the targets' speed rather than one
 * batch per poll.
 */
@Slf4j
@Component
@DeliveriesEnabled
public class WebhookDeliveryLoop {

    /** Counting every poll would be a query every 5 s. */
    private static final Duration BACKLOG_EVERY = Duration.ofMinutes(1);

    private final WebhookDeliverer deliverer;
    private final Clock clock;
    private final Duration retention;
    private final Semaphore slots;
    private final PerHostSlots hostSlots;
    private final ExecutorService sends = Executors.newThreadPerTaskExecutor(
            Thread.ofVirtual().name("webhook-delivery-", 0).factory());
    private final AtomicBoolean claiming = new AtomicBoolean();
    /** The last claim left due deliveries behind; the next finished send claims again. */
    private final AtomicBoolean moreDue = new AtomicBoolean();
    /** A drain was asked for while another claimed; that claim may not have seen the freed slot. */
    private final AtomicBoolean drainSkipped = new AtomicBoolean();

    private final AtomicLong backlogMetric = new AtomicLong();
    private volatile Instant backlogCountedAt = Instant.MIN;

    public WebhookDeliveryLoop(
            WebhookDeliverer deliverer,
            MeterRegistry meters,
            Clock clock,
            @Value("${app.automations.delivery.max-concurrent:16}") int maxConcurrent,
            @Value("${app.automations.delivery.per-host:4}") int perHost,
            @Value("${app.automations.retention:7d}") Duration retention) {
        this.deliverer = deliverer;
        this.clock = clock;
        this.retention = retention;
        this.slots = new Semaphore(maxConcurrent);
        this.hostSlots = new PerHostSlots(perHost);
        Gauge.builder("automations.delivery.backlog", backlogMetric, AtomicLong::get)
                .description("Deliveries waiting for their next attempt")
                .register(meters);
    }

    @PreDestroy
    void stop() {
        sends.shutdown();
        try {
            if (!sends.awaitTermination(20, TimeUnit.SECONDS)) {
                log.info("Delivery worker stopped mid-send; those leases run out and are sent again");
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    @Scheduled(
            fixedDelayString = "${app.automations.delivery.poll-interval:5s}",
            initialDelayString = "${app.automations.delivery.poll-interval:5s}")
    public void poll() {
        Instant now = clock.instant();
        if (backlogCountedAt.isBefore(now.minus(BACKLOG_EVERY))) {
            backlogCountedAt = now;
            try {
                backlogMetric.set(deliverer.backlog());
            } catch (RuntimeException failure) {
                log.warn("Delivery backlog could not be read", failure);
            }
        }
        drain();
    }

    void drain() {
        do {
            if (!claiming.compareAndSet(false, true)) {
                drainSkipped.set(true);
                return;
            }
            try {
                DeliveryLeases taken = deliverer.claim(slots.availablePermits(), hostSlots);
                if (taken.moreDue()) {
                    moreDue.set(true);
                }
                taken.leases().forEach(this::submit);
            } catch (RuntimeException failure) {
                log.warn("Delivery claim failed", failure);
            } finally {
                claiming.set(false);
            }
        } while (drainSkipped.getAndSet(false));
    }

    private void submit(DeliveryLease lease) {
        slots.acquireUninterruptibly();
        try {
            sends.submit(() -> send(lease));
        } catch (RuntimeException rejected) {
            // Shutting down: the lease runs out and another worker sends it.
            slots.release();
            hostSlots.release(lease.host());
        }
    }

    private void send(DeliveryLease lease) {
        try {
            deliverer.deliver(lease);
        } catch (RuntimeException failure) {
            log.warn(
                    "Delivery {} failed unexpectedly; its lease runs out and it is retried",
                    lease.deliveryId(),
                    failure);
        } finally {
            hostSlots.release(lease.host());
            slots.release();
        }
        if (moreDue.getAndSet(false)) {
            drain();
        }
    }

    @Scheduled(
            fixedDelayString = "${app.automations.housekeeping-interval:1h}",
            initialDelayString = "${app.automations.housekeeping-interval:1h}")
    public void housekeeping() {
        try {
            deliverer.turnOffLongFailing();
        } catch (RuntimeException failure) {
            log.warn("Automations housekeeping could not turn off long-failing automations", failure);
        }
        try {
            deliverer.purge(retention);
        } catch (RuntimeException failure) {
            log.warn("Automations housekeeping could not purge", failure);
        }
    }
}
