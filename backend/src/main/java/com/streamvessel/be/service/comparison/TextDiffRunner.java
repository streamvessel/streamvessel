package com.streamvessel.be.service.comparison;

import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Runs line diffs on a few platform threads of their own, never on the request's virtual thread,
 * so one costly diff cannot hold a carrier of the single API instance. A full pool refuses the
 * diff at once; a diff past its deadline answers "too different".
 */
@Slf4j
@Component
public class TextDiffRunner {

    static final int THREADS = 2;
    static final int QUEUE = 4;
    static final Duration DEADLINE = Duration.ofSeconds(2);

    /** How long past the deadline to wait for a diff that has not yet noticed it. */
    private static final Duration GRACE = Duration.ofMillis(500);

    private final ThreadPoolExecutor pool;
    private final Duration deadline;

    @Autowired
    public TextDiffRunner() {
        this(THREADS, QUEUE, DEADLINE);
    }

    TextDiffRunner(int threads, int queue, Duration deadline) {
        BlockingQueue<Runnable> waiting = queue == 0 ? new SynchronousQueue<>() : new ArrayBlockingQueue<>(queue);
        this.pool = new ThreadPoolExecutor(
                threads,
                threads,
                0,
                TimeUnit.MILLISECONDS,
                waiting,
                Thread.ofPlatform().name("text-diff-", 0).daemon().factory(),
                new ThreadPoolExecutor.AbortPolicy());
        this.deadline = deadline;
    }

    /**
     * The diff, or a "too different" answer when it runs past the deadline. The deadline counts
     * from now, so time spent waiting in the queue is part of it.
     *
     * @throws DiffPoolFullException when every thread is busy and the queue is full
     */
    public TextDiffResult run(TextDiffRequest request) {
        long deadlineNanos = System.nanoTime() + deadline.toNanos();
        Future<TextDiffResult> diff = submit(() -> TextDiff.compute(request, deadlineNanos));
        try {
            return diff.get(deadline.plus(GRACE).toNanos(), TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) {
            diff.cancel(true);
            return TextDiffResult.tooDifferent(
                    TextDiff.Lines.of(request.from().text()).size(),
                    TextDiff.Lines.of(request.to().text()).size(),
                    "The diff took longer than this tool allows.");
        } catch (InterruptedException e) {
            diff.cancel(true);
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while waiting for a diff");
        } catch (ExecutionException e) {
            log.warn("A text diff failed", e.getCause());
            throw new IllegalStateException("The diff failed");
        }
    }

    <T> Future<T> submit(Callable<T> work) {
        try {
            return pool.submit(work);
        } catch (RejectedExecutionException e) {
            throw new DiffPoolFullException();
        }
    }

    @PreDestroy
    public void stop() {
        pool.shutdownNow();
    }
}
