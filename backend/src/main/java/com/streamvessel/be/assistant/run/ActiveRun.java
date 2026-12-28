package com.streamvessel.be.assistant.run;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

/**
 * A run in progress, as the gate holds it: whose, on which thread, and the messages the user sent
 * while it runs. A queued message is taken before the run's next call to the AI service. The run
 * finishes only through {@link #finishIfIdle}, which closes the queue in the same step, so a
 * message is either taken or refused, never accepted and dropped.
 */
public final class ActiveRun {

    /** Past this many waiting messages, another is refused as busy. */
    static final int MAX_QUEUED = 10;

    /** A message sent while the run was going; {@code messageId} is the web app's own. */
    public record QueuedMessage(String messageId, String content) {}

    /** What became of a message sent to this run. */
    public enum Queueing {
        QUEUED,
        RUN_NOT_ACTIVE,
        TOO_MANY_WAITING
    }

    private final Long userId;
    private final String threadId;
    private final Runnable onStop;
    private final Consumer<List<String>> onSuperseded;
    private final Deque<QueuedMessage> queue = new ArrayDeque<>();
    private final CompletableFuture<Void> finished = new CompletableFuture<>();
    private boolean closed;
    private volatile boolean stopped;

    ActiveRun(Long userId, String threadId, Runnable onStop, Consumer<List<String>> onSuperseded) {
        this.userId = userId;
        this.threadId = threadId;
        this.onStop = onStop;
        this.onSuperseded = onSuperseded;
    }

    /** A run with no stream behind it, for tests of the runner. */
    static ActiveRun detached(Long userId, String threadId) {
        return new ActiveRun(userId, threadId, () -> {}, untaken -> {});
    }

    Long userId() {
        return userId;
    }

    String threadId() {
        return threadId;
    }

    public synchronized Queueing queue(QueuedMessage message) {
        if (closed) {
            return Queueing.RUN_NOT_ACTIVE;
        }
        if (queue.size() >= MAX_QUEUED) {
            return Queueing.TOO_MANY_WAITING;
        }
        queue.addLast(message);
        return Queueing.QUEUED;
    }

    synchronized List<QueuedMessage> takeQueued() {
        List<QueuedMessage> taken = List.copyOf(queue);
        queue.clear();
        return taken;
    }

    /** Closes the queue unless a message is waiting: true means the run may finish now. */
    synchronized boolean finishIfIdle() {
        if (!queue.isEmpty()) {
            return false;
        }
        closed = true;
        return true;
    }

    /**
     * Ends the run's queue whatever is in it: the run failed or was taken over. Answers the ids of
     * the messages it never took, for the web app to give back to the user.
     */
    synchronized List<String> close() {
        closed = true;
        List<String> untaken = queue.stream().map(QueuedMessage::messageId).toList();
        queue.clear();
        return untaken;
    }

    /** The user pressed Stop: no new step starts, and the call to the AI service is aborted. */
    public void stop() {
        stopped = true;
        synchronized (this) {
            // Closed to new messages; those already accepted are taken before the run finishes.
            closed = true;
        }
        onStop.run();
    }

    boolean stopped() {
        return stopped;
    }

    /** A new run of the same user takes this one's place. */
    void supersede() {
        onSuperseded.accept(close());
    }

    CompletableFuture<Void> finished() {
        return finished;
    }
}
