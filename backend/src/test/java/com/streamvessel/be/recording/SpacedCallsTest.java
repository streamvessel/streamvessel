package com.streamvessel.be.recording;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class SpacedCallsTest {

    @Test
    void eachCallStartsAnIntervalAfterTheOneBeforeAndTheAnswersKeepTheItemsOrder() {
        List<Duration> waits = new CopyOnWriteArrayList<>();

        List<String> answers = new SpacedCalls(waits::add).run(List.of(1, 2, 3), Duration.ofMillis(150), n -> "#" + n);

        assertThat(answers).containsExactly("#1", "#2", "#3");
        assertThat(waits).containsExactly(Duration.ofMillis(150), Duration.ofMillis(150));
    }

    @Test
    void aZeroIntervalStartsEveryCallAtOnce() {
        List<Duration> waits = new CopyOnWriteArrayList<>();

        new SpacedCalls(waits::add).run(List.of(1, 2, 3), Duration.ZERO, n -> n);

        assertThat(waits).isEmpty();
    }

    @Test
    void noCallStartsAfterOneHasFailedAndTheFailureIsThrownAsItIs() {
        AtomicInteger started = new AtomicInteger();
        IllegalArgumentException refusal = new IllegalArgumentException("429");

        assertThatThrownBy(() -> new SpacedCalls().run(List.of(1, 2, 3, 4), Duration.ofMillis(200), n -> {
                    started.incrementAndGet();
                    throw refusal;
                }))
                .isSameAs(refusal);
        assertThat(started).hasValue(1);
    }

    @Test
    void theEarliestFailureInTheItemsOrderIsThrownEvenWhenALaterOneFailsFirst() {
        IllegalStateException first = new IllegalStateException("first");

        assertThatThrownBy(() -> new SpacedCalls().run(List.of(1, 2), Duration.ZERO, n -> {
                    if (n == 1) {
                        sleep(100);
                        throw first;
                    }
                    throw new IllegalStateException("second");
                }))
                .isSameAs(first);
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
