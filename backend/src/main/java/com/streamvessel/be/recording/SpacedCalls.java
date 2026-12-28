package com.streamvessel.be.recording;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * Starts one provider call per item, an interval apart, to stay under the provider's rate limit. After a
 * failure no call starts; a running one is never interrupted, as it may be refreshing a single-use token.
 */
@Component
public class SpacedCalls {

    /** A test passes one that records the wait instead. */
    @FunctionalInterface
    public interface Pause {
        void pause(Duration wait) throws InterruptedException;
    }

    private final Pause pause;

    public SpacedCalls() {
        this(Thread::sleep);
    }

    public SpacedCalls(Pause pause) {
        this.pause = pause;
    }

    /** The answers in the items' order; the earliest failure is thrown as it is. */
    public <T, R> List<R> run(List<T> items, Duration interval, Function<T, R> call) {
        try (ExecutorService calls = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<R>> started = new ArrayList<>();
            for (T item : items) {
                if (!started.isEmpty() && interval.isPositive()) {
                    pause.pause(interval);
                }
                if (started.stream().anyMatch(answer -> answer.state() == Future.State.FAILED)) {
                    break;
                }
                started.add(calls.submit(() -> call.apply(item)));
            }
            List<R> answers = new ArrayList<>();
            for (Future<R> answer : started) {
                answers.add(answer.get());
            }
            return answers;
        } catch (ExecutionException e) {
            // A Function throws nothing checked.
            if (e.getCause() instanceof Error error) {
                throw error;
            }
            throw (RuntimeException) e.getCause();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while asking the provider", e);
        }
    }
}
