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
import java.util.concurrent.atomic.AtomicLong;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Runs line diffs on a few platform threads of their own, never on the request's virtual thread,
 * so one costly diff cannot hold a carrier of the single API instance. A full pool refuses the
 * diff at once, and so does one that stays busy past a queued diff's deadline; a diff that runs
 * past its deadline answers "too different".
 */
@Slf4j
@Component
public class TextDiffRunner {

    private static final int THREADS = 2;
    private static final int QUEUE = 4;
    static final Duration DEADLINE = Duration.ofSeconds(2);

    /** How long past the deadline to wait for a diff that has not yet noticed it. */
    private static final Duration GRACE = Duration.ofMillis(500);

    private static final long NOT_STARTED = Long.MIN_VALUE;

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
     * from when a thread starts the diff. A diff still queued when the deadline and its grace have
     * passed is refused like a full pool, since a retry can answer it.
     *
     * @throws DiffPoolFullException when every thread is busy and the queue is full, or stayed busy
     */
    public TextDiffResult run(TextDiffRequest request) {
        long waitNanos = deadline.plus(GRACE).toNanos();
        AtomicLong startedAt = new AtomicLong(NOT_STARTED);
        Future<TextDiffResult> diff = submit(() -> {
            long now = System.nanoTime();
            startedAt.set(now);
            return TextDiff.compute(request, now + deadline.toNanos());
        });
        try {
            try {
                return diff.get(waitNanos, TimeUnit.NANOSECONDS);
            } catch (TimeoutException queuedOrSlow) {
                long started = startedAt.get();
                if (started == NOT_STARTED) {
                    diff.cancel(false);
                    pool.purge();
                    throw new DiffPoolFullException();
                }
                long left = started + waitNanos - System.nanoTime();
                return diff.get(Math.max(left, 0), TimeUnit.NANOSECONDS);
            }
        } catch (TimeoutException timedOut) {
            diff.cancel(true);
            return TextDiffResult.tooDifferent(
                    TextDiff.Lines.count(request.from().text()),
                    TextDiff.Lines.count(request.to().text()),
                    "The diff took longer than this tool allows.");
        } catch (InterruptedException interrupted) {
            diff.cancel(true);
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while waiting for a diff");
        } catch (ExecutionException failure) {
            log.warn("A text diff failed", failure.getCause());
            throw new IllegalStateException("The diff failed");
        }
    }

    <T> Future<T> submit(Callable<T> work) {
        try {
            return pool.submit(work);
        } catch (RejectedExecutionException rejected) {
            throw new DiffPoolFullException();
        }
    }

    @PreDestroy
    public void stop() {
        pool.shutdownNow();
    }
}
