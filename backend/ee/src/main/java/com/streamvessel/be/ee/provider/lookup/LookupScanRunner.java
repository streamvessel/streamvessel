package com.streamvessel.be.ee.provider.lookup;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs a scan of the provider's storage on a virtual thread of its own, at most one at a time. Never on the {@code
 * Scheduled} thread, which the transfer worker's polls share: a scan reads every user and group, and
 * claiming transfers must not wait for it. A start while a scan is in flight does nothing.
 */
final class LookupScanRunner implements AutoCloseable {

    private final ExecutorService scans =
            Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());
    private final AtomicBoolean busy = new AtomicBoolean();

    /** Starts {@code scan} unless one is still running; {@code scan} handles its own failures. */
    void start(Runnable scan) {
        if (!busy.compareAndSet(false, true)) {
            return;
        }
        try {
            scans.submit(() -> {
                try {
                    scan.run();
                } finally {
                    busy.set(false);
                }
            });
        } catch (RuntimeException rejected) {
            // Shutting down: the scan never runs.
            busy.set(false);
        }
    }

    @Override
    public void close() {
        scans.shutdownNow();
        try {
            scans.awaitTermination(10, TimeUnit.SECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }
}
