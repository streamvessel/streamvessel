package com.streamvessel.be.webhook.delivery;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.random.RandomGenerator;

/**
 * Each wait is stretched by up to 20% at random, so the retries from one outage don't all reach a
 * recovered target at once.
 */
public final class RetrySchedule {

    private static final List<Duration> WAITS = List.of(
            Duration.ofMinutes(1),
            Duration.ofMinutes(5),
            Duration.ofMinutes(30),
            Duration.ofHours(2),
            Duration.ofHours(6));

    public static final int MAX_ATTEMPTS = WAITS.size() + 1;

    private static final double MAX_JITTER = 0.2;

    private RetrySchedule() {}

    /** Empty when {@code attemptsMade} was the last attempt. */
    public static Optional<Instant> next(int attemptsMade, Instant now, RandomGenerator random) {
        if (attemptsMade < 1 || attemptsMade >= MAX_ATTEMPTS) {
            return Optional.empty();
        }
        Duration wait = WAITS.get(attemptsMade - 1);
        long jitterMillis = (long) (wait.toMillis() * MAX_JITTER * random.nextDouble());
        return Optional.of(now.plus(wait).plusMillis(jitterMillis));
    }
}
