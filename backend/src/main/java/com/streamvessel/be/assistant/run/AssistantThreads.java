package com.streamvessel.be.assistant.run;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.time.Duration;
import java.time.Instant;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * The conversations, in memory, keyed by user and thread id. A thread idle for an hour is gone, and
 * so is everything after a deploy: the next answer to a kept call then gets {@code ThreadExpired}.
 * Bounded for the 128 MB heap: ten threads per user, and a total size past which the heaviest
 * user's least recently used thread goes first, so one user cannot push out everyone else's.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class AssistantThreads {

    static final Duration IDLE = Duration.ofHours(1);

    static final int MAX_THREADS_PER_USER = 10;

    /** Characters held across every thread, about 30 MB. */
    static final long MAX_TOTAL_CHARS = 15_000_000;

    private record Key(Long userId, String threadId) {}

    private final Map<Key, AssistantThread> threads = new ConcurrentHashMap<>();

    Optional<AssistantThread> find(Long userId, String threadId) {
        sweep();
        AssistantThread thread = threads.get(new Key(userId, threadId));
        if (thread != null) {
            thread.touch();
        }
        return Optional.ofNullable(thread);
    }

    synchronized AssistantThread findOrStart(Long userId, String threadId) {
        return find(userId, threadId).orElseGet(() -> {
            List<AssistantThread> own = threads.values().stream()
                    .filter(thread -> thread.userId().equals(userId))
                    .sorted(Comparator.comparing(AssistantThread::lastUsed))
                    .toList();
            for (int i = 0; i <= own.size() - MAX_THREADS_PER_USER; i++) {
                remove(own.get(i));
            }
            AssistantThread started = new AssistantThread(userId, threadId);
            threads.put(new Key(userId, threadId), started);
            return started;
        });
    }

    /** The card waiting in one of the user's threads under {@code confirmationId}, if any. */
    public Optional<ConfirmChangeArgs> waitingCard(Long userId, String confirmationId) {
        sweep();
        return threads.values().stream()
                .filter(thread -> thread.userId().equals(userId))
                .flatMap(thread -> thread.kept().stream())
                .map(KeptCall::card)
                .filter(card -> card.confirmationId().equals(confirmationId))
                .findFirst();
    }

    private synchronized void sweep() {
        Instant cutoff = Instant.now().minus(IDLE);
        threads.values().removeIf(thread -> thread.lastUsed().isBefore(cutoff));
        long total = threads.values().stream().mapToLong(AssistantThread::size).sum();
        while (total > MAX_TOTAL_CHARS && !threads.isEmpty()) {
            Map<Long, Long> perUser = new HashMap<>();
            threads.values().forEach(thread -> perUser.merge(thread.userId(), (long) thread.size(), Long::sum));
            Long heaviest = Collections.max(perUser.entrySet(), Map.Entry.comparingByValue())
                    .getKey();
            AssistantThread oldest = threads.values().stream()
                    .filter(thread -> thread.userId().equals(heaviest))
                    .min(Comparator.comparing(AssistantThread::lastUsed))
                    .orElseThrow();
            total -= oldest.size();
            remove(oldest);
        }
    }

    private void remove(AssistantThread thread) {
        threads.remove(new Key(thread.userId(), thread.threadId()));
    }
}
