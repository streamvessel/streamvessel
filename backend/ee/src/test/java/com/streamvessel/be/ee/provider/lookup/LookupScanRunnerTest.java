package com.streamvessel.be.ee.provider.lookup;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** A scan never holds the scheduling thread the transfer worker's polls share. */
class LookupScanRunnerTest {

    @Test
    void aScanRunsOffTheCallersThreadAndASecondStartWhileItRunsDoesNothing() throws InterruptedException {
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch finished = new CountDownLatch(1);
        AtomicReference<Thread> scanThread = new AtomicReference<>();
        AtomicInteger runs = new AtomicInteger();

        try (LookupScanRunner runner = new LookupScanRunner()) {
            runner.start(() -> {
                scanThread.set(Thread.currentThread());
                runs.incrementAndGet();
                try {
                    release.await();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                finished.countDown();
            });
            // Returned at once although the scan is still blocked.
            runner.start(runs::incrementAndGet);
            release.countDown();
            assertThat(finished.await(5, TimeUnit.SECONDS)).isTrue();
        }

        assertThat(scanThread.get()).isNotSameAs(Thread.currentThread());
        assertThat(runs).hasValue(1);
    }

    @Test
    void theNextStartRunsOnceThePreviousScanFinished() throws InterruptedException {
        CountDownLatch second = new CountDownLatch(1);
        try (LookupScanRunner runner = new LookupScanRunner()) {
            CountDownLatch first = new CountDownLatch(1);
            runner.start(first::countDown);
            assertThat(first.await(5, TimeUnit.SECONDS)).isTrue();
            // The guard clears just after the scan returns.
            for (int attempt = 0; attempt < 100 && second.getCount() > 0; attempt++) {
                runner.start(second::countDown);
                second.await(50, TimeUnit.MILLISECONDS);
            }
        }
        assertThat(second.getCount()).isZero();
    }
}
