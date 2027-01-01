package com.streamvessel.be.service.comparison;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import org.junit.jupiter.api.Test;

/** The diff pool: its deadline, and refusing at once when it is full. */
class TextDiffRunnerTest {

    private static TextDiffRequest request(String from, String to) {
        return new TextDiffRequest(
                "from",
                "to",
                DecodedText.of(from.getBytes(StandardCharsets.UTF_8)),
                DecodedText.of(to.getBytes(StandardCharsets.UTF_8)),
                false,
                3,
                64 * 1024,
                false);
    }

    @Test
    void twoFullyDifferent20000LineFilesAnswerTooDifferentWithinTheDeadline() {
        TextDiffRunner runner = new TextDiffRunner();
        try {
            long started = System.nanoTime();

            TextDiffResult result = runner.run(request("a\n".repeat(20_000), "b\n".repeat(20_000)));

            assertThat(result.tooDifferent()).isTrue();
            assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(TextDiffRunner.DEADLINE);
        } finally {
            runner.stop();
        }
    }

    @Test
    void aDiffPastItsDeadlineAnswersTooDifferent() {
        TextDiffRunner runner = new TextDiffRunner(1, 1, Duration.ZERO);
        try {
            TextDiffResult result = runner.run(request("a\nb\n", "c\nd\n"));

            assertThat(result.tooDifferent()).isTrue();
        } finally {
            runner.stop();
        }
    }

    @Test
    void aFullDiffPoolRefusesAtOnce() throws InterruptedException {
        TextDiffRunner runner = new TextDiffRunner(1, 0, Duration.ofSeconds(5));
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            runner.submit(() -> {
                started.countDown();
                release.await();
                return null;
            });
            started.await();

            assertThatThrownBy(() -> runner.run(request("a\n", "b\n"))).isInstanceOf(DiffPoolFullException.class);
        } finally {
            release.countDown();
            runner.stop();
        }
    }

    @Test
    void aDiffStillQueuedAtItsDeadlineIsRefusedForARetry() throws InterruptedException {
        TextDiffRunner runner = new TextDiffRunner(1, 1, Duration.ofMillis(100));
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            runner.submit(() -> {
                started.countDown();
                release.await();
                return null;
            });
            started.await();

            assertThatThrownBy(() -> runner.run(request("a\n", "b\n"))).isInstanceOf(DiffPoolFullException.class);
        } finally {
            release.countDown();
            runner.stop();
        }
    }
}
