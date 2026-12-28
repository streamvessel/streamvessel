package com.streamvessel.be.service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import lombok.extern.slf4j.Slf4j;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;

/**
 * Session keys from a {@link SessionTrade}, renewed in the background before they expire. Any trade
 * fits: a role the stored key pair assumes, or a signed token traded for a user's keys. See
 * docs/design-notes/assume-role.md.
 */
@Slf4j
public final class RenewingSession {

    /** Trades for a fresh set of session keys. Throws the SDK's own exception on a refusal. */
    @FunctionalInterface
    public interface SessionTrade {
        AwsSessionCredentials trade();
    }

    /**
     * Renewed with this long left, by default, which is the floor on a presigned URL the session
     * caps. Keys that last less than this get a shorter window of their own, or every request inside
     * the window would start a renewal.
     */
    public static final Duration RENEWAL_WINDOW = Duration.ofMinutes(30);

    /** Keys this close to expiry could run out before the request they sign arrives. */
    private static final Duration STALE = Duration.ofMinutes(1);

    private static final Duration RETRY_PAUSE = Duration.ofMinutes(1);

    private final SessionTrade trade;
    private final Duration renewalWindow;
    private final Duration failurePause;
    private final Clock clock;

    private volatile AwsSessionCredentials session;

    /** The one trade in flight, which every caller that needs it shares. Guarded by this. */
    private CompletableFuture<AwsSessionCredentials> renewal;

    /** No renewal inside the window starts before this. Guarded by this. */
    private Instant nextRenewal = Instant.MIN;

    /** Until then, a caller with no usable keys gets the last failed trade again. Guarded by this. */
    private Instant failedTradeAnswersUntil = Instant.MIN;

    public RenewingSession(SessionTrade trade, Clock clock) {
        this(trade, RENEWAL_WINDOW, Duration.ZERO, clock);
    }

    /**
     * @param renewalWindow renewed with this long left; less than the keys last, and over a minute
     * @param failurePause how long a failed trade is answered again to callers with no usable keys, so
     *     those behind a dead STS fail at once instead of each waiting for its own timeout
     */
    public RenewingSession(SessionTrade trade, Duration renewalWindow, Duration failurePause, Clock clock) {
        if (renewalWindow.compareTo(STALE) <= 0) {
            throw new IllegalArgumentException("The renewal window must be longer than " + STALE);
        }
        this.trade = trade;
        this.renewalWindow = renewalWindow;
        this.failurePause = failurePause;
        this.clock = clock;
    }

    /** Forgets {@code refused}, which the storage would not accept, so the next caller trades anew. */
    public synchronized void drop(AwsCredentials refused) {
        if (session == refused) {
            session = null;
        }
    }

    /** Keys for a request: the current ones, unless they are about to expire. */
    public AwsSessionCredentials forRequest() {
        AwsSessionCredentials current = session;
        if (!outlasts(current, STALE)) {
            return joined(renewalFor(STALE));
        }
        if (!outlasts(current, renewalWindow)) {
            renewalFor(renewalWindow);
        }
        return current;
    }

    /** Keys for a link, which is capped at their remaining life, so this waits for a due renewal. */
    public AwsSessionCredentials forLink() {
        AwsSessionCredentials current = session;
        if (!outlasts(current, STALE)) {
            return joined(renewalFor(STALE));
        }
        if (outlasts(current, renewalWindow)) {
            return current;
        }
        CompletableFuture<AwsSessionCredentials> pending = renewalFor(renewalWindow);
        if (pending == null) {
            return current;
        }
        try {
            return joined(pending);
        } catch (RuntimeException refusal) {
            // The wait can outlast the current keys.
            if (outlasts(current, STALE)) {
                return current;
            }
            throw refusal;
        }
    }

    /**
     * The renewal in flight, else the keys if they have {@code margin} left, else a new renewal;
     * null inside the window until {@link #nextRenewal}. Keys about to expire never wait.
     */
    private synchronized CompletableFuture<AwsSessionCredentials> renewalFor(Duration margin) {
        if (renewal != null && !renewal.isDone()) {
            return renewal;
        }
        if (outlasts(session, margin)) {
            return CompletableFuture.completedFuture(session);
        }
        if (renewal != null
                && renewal.isCompletedExceptionally()
                && clock.instant().isBefore(failedTradeAnswersUntil)) {
            return renewal;
        }
        if (margin == renewalWindow && clock.instant().isBefore(nextRenewal)) {
            return null;
        }
        renewal = CompletableFuture.supplyAsync(this::renew, Thread.ofVirtual()::start);
        return renewal;
    }

    /**
     * Runs on the renewal's own thread. Every renewal of existing keys pauses the next, before its
     * future completes: a refused one, and one whose new keys are already inside the window, as
     * from an STS that caps sessions under 30 minutes.
     */
    private AwsSessionCredentials renew() {
        boolean renewing = session != null;
        try {
            session = trade.trade();
            return session;
        } catch (RuntimeException refusal) {
            log.warn("No session keys issued: {}", refusal.getMessage());
            synchronized (this) {
                failedTradeAnswersUntil = clock.instant().plus(failurePause);
            }
            throw refusal;
        } finally {
            if (renewing) {
                synchronized (this) {
                    nextRenewal = clock.instant().plus(RETRY_PAUSE);
                }
            }
        }
    }

    private static AwsSessionCredentials joined(CompletableFuture<AwsSessionCredentials> renewal) {
        try {
            return renewal.join();
        } catch (CompletionException failed) {
            throw failed.getCause() instanceof RuntimeException refusal ? refusal : failed;
        }
    }

    /** Keys with no expiry never need renewing. */
    private boolean outlasts(AwsSessionCredentials keys, Duration margin) {
        return keys != null
                && keys.expirationTime()
                        .map(expiry -> expiry.isAfter(clock.instant().plus(margin)))
                        .orElse(true);
    }
}
