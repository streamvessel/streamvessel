package com.streamvessel.be.assistant.run;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.time.Duration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import org.springframework.stereotype.Component;

/**
 * One run per thread, two per user, eight in all, tests of an AI service counted in the eight. A new
 * run on a thread that has one going (a reload) takes over: the old run is cancelled, and the new
 * one starts once it has finished, so two runs never share a thread. Runs on the user's other
 * threads are left alone: past the user's two, or past eight, 429 {@code AssistantBusy}, and so if
 * the old run has not finished within {@link #TAKEOVER_WAIT}.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class RunGate {

    static final int MAX_RUNS = 8;

    /** Two tabs on two conversations; a third waits, so one user cannot hold every place. */
    static final int MAX_RUNS_PER_USER = 2;

    /** Long enough for a tool already running to finish; an AI call is aborted at once. */
    static final Duration TAKEOVER_WAIT = Duration.ofSeconds(5);

    private record RunKey(Long userId, String threadId) {}

    private final Map<RunKey, ActiveRun> runs = new HashMap<>();
    private final Set<Long> tests = new HashSet<>();
    /** The model list each user is asking for, by how to abort it. */
    private final Map<Long, Runnable> lists = new HashMap<>();

    /** A held place for a test of an AI service; closing it lets the next one in. */
    public interface Slot extends AutoCloseable {
        @Override
        void close();
    }

    ActiveRun admit(Long userId, String threadId, Runnable onStop, Consumer<List<String>> onSuperseded) {
        RunKey key = new RunKey(userId, threadId);
        ActiveRun run = new ActiveRun(userId, threadId, onStop, onSuperseded);
        ActiveRun previous;
        synchronized (this) {
            previous = runs.get(key);
            if (previous == null) {
                requireRoom(userId);
                runs.put(key, run);
                return run;
            }
        }
        previous.supersede();
        try {
            previous.finished().get(TAKEOVER_WAIT.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException | ExecutionException e) {
            throw new AssistantBusyException(TAKEOVER_WAIT);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssistantBusyException(TAKEOVER_WAIT);
        }
        synchronized (this) {
            if (runs.containsKey(key)) {
                // Another request on the same thread took the place first.
                throw new AssistantBusyException(TAKEOVER_WAIT);
            }
            requireRoom(userId);
            runs.put(key, run);
            return run;
        }
    }

    /** Frees the run's place; a stale run never frees the place of the one that took over. */
    void finish(ActiveRun run) {
        run.close();
        synchronized (this) {
            runs.remove(new RunKey(run.userId(), run.threadId()), run);
        }
        run.finished().complete(null);
    }

    /** The user's run on {@code threadId}, if one is going. Another user's thread is never found. */
    public synchronized Optional<ActiveRun> find(Long userId, String threadId) {
        return Optional.ofNullable(runs.get(new RunKey(userId, threadId)));
    }

    public synchronized Slot admitTest(Long userId) {
        if (tests.contains(userId) || inUse() >= MAX_RUNS) {
            throw new AssistantBusyException(AssistantBusyException.RETRY_AFTER);
        }
        tests.add(userId);
        return () -> {
            synchronized (RunGate.this) {
                tests.remove(userId);
            }
        };
    }

    private void requireRoom(Long userId) {
        long own = runs.keySet().stream()
                .filter(key -> key.userId().equals(userId))
                .count();
        if (own >= MAX_RUNS_PER_USER || inUse() >= MAX_RUNS) {
            throw new AssistantBusyException(AssistantBusyException.RETRY_AFTER);
        }
    }

    /**
     * A place for asking an AI service for its list of models, apart from the user's test so the two
     * never wait on each other, and counted in the eight. A user asks for one list at a time: a newer
     * one aborts the older ({@code abort}), which the form has moved on from.
     */
    public synchronized Slot admitList(Long userId, Runnable abort) {
        Runnable older = lists.get(userId);
        if (older == null && inUse() >= MAX_RUNS) {
            throw new AssistantBusyException(AssistantBusyException.RETRY_AFTER);
        }
        lists.put(userId, abort);
        if (older != null) {
            // Under the lock: the older list cannot have closed its slot, and so moved on to another
            // request on its thread, between being found here and being aborted.
            older.run();
        }
        return () -> {
            synchronized (RunGate.this) {
                lists.remove(userId, abort);
            }
        };
    }

    private int inUse() {
        return runs.size() + tests.size() + lists.size();
    }
}
