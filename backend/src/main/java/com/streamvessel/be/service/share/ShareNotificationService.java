package com.streamvessel.be.service.share;

import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.ShareNotificationSendRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.entity.ShareNotificationSendEntity;
import com.streamvessel.be.service.ConnectionReportProperties;
import com.streamvessel.be.util.LogThrottle;
import com.streamvessel.be.util.OncePerWindow;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.event.Level;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

/**
 * Sends the recipient's notification off the request thread.
 *
 * <p>Asynchrony is a security property here, not a latency optimisation: a synchronous send costs
 * a visible HTTPS round trip while a suppressed or declined one returns at once, which leaks
 * through timing whatever the response body conceals.
 *
 * <p>Deliberately not {@code @Transactional} and never touching {@code SecurityContextHolder} —
 * {@code @Async} propagates neither, and a transaction spanning the provider call would hold a
 * pooled connection across it.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class ShareNotificationService {

    private static final Duration DAY = Duration.ofDays(1);
    private static final Duration HOUR = Duration.ofHours(1);
    private static final Duration SUPPRESSION_LOG_INTERVAL = Duration.ofMinutes(1);
    /** 48h leaves headroom over the longest window the send log answers (24h). */
    private static final Duration SEND_RETENTION = Duration.ofHours(48);

    private static final int PURGE_BATCH_SIZE = 500;

    private final ShareRecipientService recipients;
    private final ShareRecipientRepository recipientRepository;
    private final ShareNotificationSendRepository sends;
    private final ShareNotificationMailer mailer;
    private final ShareProperties properties;
    /** Support mail has one address app-wide; app.support.inbox is not report-specific. */
    private final ConnectionReportProperties supportProperties;

    private final Clock clock;

    private final LogThrottle perRecipientLog = new LogThrottle(SUPPRESSION_LOG_INTERVAL);
    private final LogThrottle globalLog = new LogThrottle(SUPPRESSION_LOG_INTERVAL);
    private final LogThrottle pairLog = new LogThrottle(SUPPRESSION_LOG_INTERVAL);

    private final OncePerWindow digestWindow = new OncePerWindow(HOUR);
    private final OncePerWindow alarmWindow = new OncePerWindow(HOUR);
    private final OncePerWindow purgeWindow = new OncePerWindow(HOUR);

    @Async("shareNotificationExecutor")
    public void notifyOnGrant(ShareNotification notification) {
        newRecipientAlarm(clock.instant());
        UUID rowId = notification.recipientRowId();
        if (notification.invitationMail() == InvitationMail.REPEAT_INVITATION) {
            Instant claimedAt = clock.instant();
            if (recipients.claimForRepeat(rowId, notification.seenNotifyCount(), claimedAt)) {
                dispatch(rowId, notification.recipientEmail(), () -> mailer.send(notification), claimedAt);
            }
        } else if (recipients.claimForSend(rowId, notification.seenNotifyCount())) {
            dispatch(rowId, notification.recipientEmail(), () -> mailer.send(notification), null);
        }
    }

    @Async("shareNotificationExecutor")
    public void resend(ShareNotification notification) {
        Instant claimedAt = clock.instant();
        if (recipients.claimForResend(notification.recipientRowId(), claimedAt)) {
            dispatch(
                    notification.recipientRowId(),
                    notification.recipientEmail(),
                    () -> mailer.send(notification),
                    claimedAt);
        }
    }

    /**
     * A downgrade or a revoke. Deliberately not built on {@link #dispatch}, the grant/resend
     * machinery: that method's claim and its releaseClaim/recordSent/recordFailed trio all pivot on
     * {@code notifyStatus}, a column that describes the invitation's own delivery, not this event's.
     * {@link ShareRecipientService#recordChangeAttemptIfAccepted} is this path's own gate: the
     * ACCEPTED check in one statement, so a withdrawal landing mid-dispatch cannot slip a mail out.
     * Sets no exclusive claim, so two access changes seconds apart each get their own mail, bounded
     * by the recipient's daily cap and the global budget. Not preceded by {@link
     * #newRecipientAlarm}: that alarm watches for a burst of brand new ledger rows, and neither a
     * downgrade nor a revoke creates one.
     */
    @Async("shareNotificationExecutor")
    public void notifyOnChange(ShareChangeNotification notification) {
        dispatchChange(
                notification.recipientRowId(),
                notification.recipientEmail(),
                () -> mailer.sendAccessChanged(notification));
    }

    /**
     * Any exit that is not a delivered mail must release the claim: SENDING is claimable only by
     * resend, so a row left in it is invisible to every later grant.
     *
     * A resend or repeat ({@code resendClaimedAt} set) keeps its count when the recipient's daily
     * cap held it back, so every pair reads the same to the owner, five presses and then a 429,
     * whatever others mailed that address. It keeps it when the provider failed too, so an outage
     * cannot be pressed past the limit. Only the global budget gives it back: that says nothing
     * about the recipient.
     */
    private void dispatch(UUID rowId, String recipientEmail, Runnable send, Instant resendClaimedAt) {
        Instant now = clock.instant();
        try {
            if (overRecipientDailyCap(recipientEmail, now)) {
                recipients.releaseClaim(rowId);
                return;
            }
            if (overGlobalBudget(now)) {
                recipients.releaseClaim(rowId);
                releaseResend(rowId, resendClaimedAt);
                return;
            }
            send.run();
            recordGlobalSend(recipientEmail, now);
            recipients.recordSent(rowId);
        } catch (EmailDeliveryException e) {
            // The grant is already committed, so a provider outage must not fail anything the
            // caller sees.
            log.warn("Share notification failed to send (rowId={})", rowId, e);
            recipients.recordFailed(rowId);
        } catch (RuntimeException e) {
            recipients.releaseClaim(rowId);
            releaseResend(rowId, resendClaimedAt);
            throw e;
        }
    }

    private void releaseResend(UUID rowId, Instant resendClaimedAt) {
        if (resendClaimedAt != null) {
            recipients.releaseResend(rowId, resendClaimedAt);
        }
    }

    /**
     * The access-changed counterpart to {@link #dispatch}. It takes no claim, so there is nothing to
     * release on any exit.
     */
    private void dispatchChange(UUID rowId, String recipientEmail, Runnable send) {
        Instant now = clock.instant();
        if (suppressedGlobally(recipientEmail, now)) {
            return;
        }
        if (!recipients.recordChangeAttemptIfAccepted(rowId)) {
            pairLog.log(
                    log,
                    now,
                    Level.INFO,
                    "Access-changed notification not sent: the invitation is not accepted, or was withdrawn (rowId={})",
                    rowId);
            return;
        }
        try {
            send.run();
            recordGlobalSend(recipientEmail, now);
            recipients.recordChangeSent(rowId);
        } catch (EmailDeliveryException e) {
            // The attempt is already counted; nothing further to record.
            log.warn("Access-changed notification failed to send (rowId={})", rowId, e);
        }
    }

    /** The ceilings across pairs: the recipient's daily cap across owners and the global budget. */
    private boolean suppressedGlobally(String recipientEmail, Instant now) {
        return overRecipientDailyCap(recipientEmail, now) || overGlobalBudget(now);
    }

    private boolean overRecipientDailyCap(String recipientEmail, Instant now) {
        if (sends.countByRecipientEmailAndSentAtAfter(recipientEmail, now.minus(DAY))
                >= properties.maxNotificationsPerRecipientPerDay()) {
            perRecipientLog.log(log, now, Level.INFO, "Share notification suppressed by the per-recipient daily cap");
            return true;
        }
        return false;
    }

    private boolean overGlobalBudget(Instant now) {
        long globally = sends.countBySentAtAfter(now.minus(HOUR));
        if (globally >= properties.maxNotificationsPerHour()) {
            globalLog.log(
                    log,
                    now,
                    Level.WARN,
                    "Share notification suppressed by the global mail budget (window={})",
                    globally);
            digest(globally, now);
            return true;
        }
        return false;
    }

    private void recordGlobalSend(String recipientEmail, Instant now) {
        ShareNotificationSendEntity send = new ShareNotificationSendEntity();
        send.setRecipientEmail(recipientEmail);
        send.setSentAt(now);
        sends.save(send);
        purge(now);
    }

    /** Windowed, or every send pays for a DELETE that usually removes nothing. */
    private void purge(Instant now) {
        Instant claimed = purgeWindow.claim(now);
        if (claimed == null) {
            return;
        }
        try {
            sends.deleteOlderThan(now.minus(SEND_RETENTION), PURGE_BATCH_SIZE);
            purgeWindow.commit(claimed, now);
        } catch (DataAccessException e) {
            // Housekeeping, not this notification. Narrow so a bug in the call itself surfaces.
            log.warn("Share notification send-log purge failed, continuing without it", e);
        }
    }

    /**
     * Suppression alone would let an attacker hold the budget exhausted and silence every real
     * notification; one digest per window cannot amplify and makes that visible to support.
     */
    private void digest(long sentThisWindow, Instant now) {
        if (!supportProperties.hasInbox()) {
            return; // each suppression is already logged, throttled; there is no inbox to tell
        }
        Instant claimed = digestWindow.claim(now);
        if (claimed == null) {
            return;
        }
        try {
            mailer.sendSuppressionDigest(supportProperties.inbox(), sentThisWindow);
            digestWindow.commit(claimed, now);
        } catch (EmailDeliveryException e) {
            log.warn("Share notification suppression digest failed to send (window={})", sentThisWindow, e);
        }
    }

    /**
     * Never refuses anything — it only tells support the rate is unusual, and it is the only
     * compensating control for a ceiling that deliberately never refuses.
     *
     * <p>The count runs on every grant and only the <em>mail</em> is windowed, as in
     * {@link #digest}. Windowing the count instead would let a burst that lands inside an already
     * spent window go unseen: the rolling hour drains before the window reopens, so the spike
     * would be invisible for good. {@code idx_share_recipients_created} is what makes the count
     * cheap enough to run every time.
     */
    private void newRecipientAlarm(Instant now) {
        long created = recipientRepository.countByCreatedAtAfter(now.minus(HOUR));
        if (created < properties.newRecipientsPerHourAlarm()) {
            return;
        }
        Instant claimed = alarmWindow.claim(now);
        if (claimed == null) {
            return;
        }
        try {
            if (supportProperties.hasInbox()) {
                mailer.sendNewRecipientAlarm(supportProperties.inbox(), created);
            } else {
                log.warn("Share new-recipient alarm: {} recipients in the last hour, no support inbox", created);
            }
            alarmWindow.commit(claimed, now);
        } catch (EmailDeliveryException e) {
            log.warn("Share new-recipient alarm failed to send (window={})", created, e);
        }
    }
}
