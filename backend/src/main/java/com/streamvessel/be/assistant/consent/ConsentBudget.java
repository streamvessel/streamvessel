package com.streamvessel.be.assistant.consent;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * How many objects a user's assistant changed under consent in the last hour. Past 5,000 a change
 * asks again, whatever the consent. In memory, like the threads: a deploy starts it again.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class ConsentBudget {

    /** A call changing more than this asks, consent or not. */
    public static final long PER_CALL = 1000;
    /** A run's changes under consent past this ask. */
    public static final long PER_RUN = 1000;
    /** A user's changes under consent in an hour past this ask. */
    public static final long PER_HOUR = 5000;

    static final Duration WINDOW = Duration.ofHours(1);

    private record Spent(Instant at, long objects) {}

    private final Map<Long, Deque<Spent>> spent = new ConcurrentHashMap<>();
    private final Clock clock;

    @Autowired
    public ConsentBudget() {
        this(Clock.systemUTC());
    }

    ConsentBudget(Clock clock) {
        this.clock = clock;
    }

    /** Spends {@code objects} for the user if the hour's budget holds them; false, spending nothing, if not. */
    public boolean trySpend(Long userId, long objects) {
        Instant now = clock.instant();
        Deque<Spent> entries = spent.computeIfAbsent(userId, id -> new ArrayDeque<>());
        synchronized (entries) {
            while (!entries.isEmpty() && entries.peekFirst().at().isBefore(now.minus(WINDOW))) {
                entries.removeFirst();
            }
            long used = entries.stream().mapToLong(Spent::objects).sum();
            if (used + objects > PER_HOUR) {
                return false;
            }
            entries.addLast(new Spent(now, objects));
            return true;
        }
    }
}
