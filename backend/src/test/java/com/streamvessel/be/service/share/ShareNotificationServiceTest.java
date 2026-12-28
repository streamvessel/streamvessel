package com.streamvessel.be.service.share;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyShort;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.ShareNotificationSendRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.ConnectionReportProperties;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ShareNotificationServiceTest {

    private static final UUID ROW = UUID.randomUUID();

    private final ShareRecipientService recipients = mock(ShareRecipientService.class);
    private final ShareRecipientRepository recipientRepository = mock(ShareRecipientRepository.class);
    private final ShareNotificationSendRepository sends = mock(ShareNotificationSendRepository.class);
    private final ShareNotificationMailer mailer = mock(ShareNotificationMailer.class);
    private final ShareProperties properties = new ShareProperties(10, 25, 5, 5, 500, 5, 100);
    private final ConnectionReportProperties supportProperties = new ConnectionReportProperties(
            "support@test.com", new ConnectionReportProperties.Report(262144, 16, 5, 200, 20, true));
    private static final Instant NOW = Instant.parse("2026-08-28T10:00:00Z");
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final ShareNotificationService service = new ShareNotificationService(
            recipients, recipientRepository, sends, mailer, properties, supportProperties, clock);

    private static ShareNotification notification() {
        return new ShareNotification(
                ROW,
                (short) 0,
                InvitationMail.FIRST_INVITATION,
                "r@test.com",
                "o@test.com",
                "Photos",
                "s3://b/",
                SharePermission.READ);
    }

    @Test
    void doesNotSendWhenTheClaimFails() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(false);

        service.notifyOnGrant(notification());

        verify(mailer, never()).send(any());
    }

    @Test
    void sendsAndRecordsTheOutcome() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);

        service.notifyOnGrant(notification());

        verify(mailer).send(any());
        verify(recipients).recordSent(ROW);
        verify(sends).save(any());
    }

    @Test
    void releasesTheClaimWhenThePerRecipientWindowIsSpent() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);
        when(sends.countByRecipientEmailAndSentAtAfter(eq("r@test.com"), any())).thenReturn(5L);

        service.notifyOnGrant(notification());

        verify(mailer, never()).send(any());
        // Suppression must release rather than consume a counter: a ceiling stopped the mail, and
        // this pair's invitation insert already happened, so only an explicit resend — never a
        // later grant — gets another try.
        verify(recipients).releaseClaim(ROW);
        verify(recipients, never()).recordFailed(ROW);
    }

    @Test
    void releasesTheClaimAndDigestsWhenTheGlobalBudgetIsSpent() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);
        when(sends.countBySentAtAfter(any())).thenReturn(100L);

        service.notifyOnGrant(notification());

        verify(mailer, never()).send(any());
        verify(recipients).releaseClaim(ROW);
        verify(mailer).sendSuppressionDigest("support@test.com", 100L);
    }

    @Test
    void recordsFailedWithoutSpendingTheSendBudgetWhenTheProviderRejects() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);
        doThrow(new EmailDeliveryException("boom", null)).when(mailer).send(any());

        service.notifyOnGrant(notification());

        verify(recipients).recordFailed(ROW);
        verify(sends, never()).save(any());
    }

    @Test
    void releasesTheClaimIfTheSendFailsUnexpectedly() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);
        doThrow(new IllegalStateException("bug")).when(mailer).send(any());

        try {
            service.notifyOnGrant(notification());
        } catch (IllegalStateException expected) {
            // rethrown to the uncaught handler
        }

        // SENDING is outside the grant path's claimable set, so an unreleased row is invisible to
        // every later grant and only a resend could rescue it.
        verify(recipients).releaseClaim(ROW);
    }

    @Test
    void digestsWhenTheNewRecipientRateIsAboveTheAlarm() {
        when(recipientRepository.countByCreatedAtAfter(any())).thenReturn(500L);
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(false);

        service.notifyOnGrant(notification());

        // Never a refusal — the grant already happened; this only tells support.
        verify(mailer).sendNewRecipientAlarm("support@test.com", 500L);
    }

    @Test
    void mailsNoAlarmOrDigestWhenNoInboxIsConfigured() {
        ShareNotificationService noInbox = new ShareNotificationService(
                recipients,
                recipientRepository,
                sends,
                mailer,
                properties,
                new ConnectionReportProperties("", supportProperties.report()),
                clock);
        when(recipientRepository.countByCreatedAtAfter(any())).thenReturn(500L);
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(true);
        when(sends.countBySentAtAfter(any())).thenReturn(100L);

        noInbox.notifyOnGrant(notification());

        verify(mailer, never()).sendNewRecipientAlarm(anyString(), anyLong());
        verify(mailer, never()).sendSuppressionDigest(anyString(), anyLong());
        verify(recipients).releaseClaim(ROW);
    }

    /**
     * The count must run on every grant, with only the mail windowed. Windowing the count instead
     * lets a burst inside an already-spent window go unseen: the rolling hour drains before the
     * window reopens. A quiet grant first, then the burst — the alarm must still fire.
     */
    @Test
    void aQuietGrantDoesNotBlindTheAlarmForTheRestOfTheHour() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(false);
        when(recipientRepository.countByCreatedAtAfter(any())).thenReturn(3L);
        service.notifyOnGrant(notification());
        verify(mailer, never()).sendNewRecipientAlarm(anyString(), anyLong());

        when(recipientRepository.countByCreatedAtAfter(any())).thenReturn(500L);
        service.notifyOnGrant(notification());

        verify(mailer).sendNewRecipientAlarm("support@test.com", 500L);
    }

    @Test
    void theAlarmMailsOncePerWindowEvenWhileTheRateStaysHigh() {
        when(recipients.claimForSend(ROW, (short) 0)).thenReturn(false);
        when(recipientRepository.countByCreatedAtAfter(any())).thenReturn(500L);

        service.notifyOnGrant(notification());
        service.notifyOnGrant(notification());

        verify(mailer, times(1)).sendNewRecipientAlarm(anyString(), anyLong());
    }

    @Test
    void resendClaimsWithTheWiderSetAndStillRespectsCeilings() {
        when(recipients.claimForResend(ROW, NOW)).thenReturn(true);
        when(sends.countBySentAtAfter(any())).thenReturn(100L);

        service.resend(notification());

        verify(recipients).claimForResend(ROW, NOW);
        verify(mailer, never()).send(any());
        verify(recipients).releaseClaim(ROW);
        // The global budget says nothing about the recipient, so the resend does not count.
        verify(recipients).releaseResend(ROW, NOW);
    }

    /**
     * The recipient's cap across owners keeps the count, so the owner meets the same 429 after five
     * presses whatever others mailed that address.
     */
    @Test
    void aResendTheRecipientsDailyCapHeldBackStillCounts() {
        when(recipients.claimForResend(ROW, NOW)).thenReturn(true);
        when(sends.countByRecipientEmailAndSentAtAfter(any(), any())).thenReturn(5L);

        service.resend(notification());

        verify(mailer, never()).send(any());
        verify(recipients).releaseClaim(ROW);
        verify(recipients, never()).releaseResend(any(), any());
    }

    /** The provider was asked, so the resend counts: an outage cannot be pressed past the day's limit. */
    @Test
    void aResendTheProviderFailedStillCounts() {
        when(recipients.claimForResend(ROW, NOW)).thenReturn(true);
        doThrow(new EmailDeliveryException("provider down", null)).when(mailer).send(any());

        service.resend(notification());

        verify(recipients).recordFailed(ROW);
        verify(recipients, never()).releaseResend(any(), any());
    }

    @Test
    void aDeliveredResendCounts() {
        when(recipients.claimForResend(ROW, NOW)).thenReturn(true);

        service.resend(notification());

        verify(mailer).send(any());
        verify(recipients).recordSent(ROW);
        verify(recipients, never()).releaseResend(any(), any());
    }

    @Test
    void aRepeatInvitationClaimsUnderTheDailyLimit() {
        ShareNotification repeat = new ShareNotification(
                ROW,
                (short) 1,
                InvitationMail.REPEAT_INVITATION,
                "r@test.com",
                "o@test.com",
                "Photos",
                "s3://b/",
                SharePermission.READ);

        service.notifyOnGrant(repeat);

        verify(recipients).claimForRepeat(ROW, (short) 1, NOW);
        verify(recipients, never()).claimForSend(any(), anyShort());
        verify(mailer, never()).send(any());
    }

    @Test
    void aFirstInvitationHasNoDailyLimit() {
        service.notifyOnGrant(notification());

        verify(recipients).claimForSend(ROW, (short) 0);
        verify(recipients, never()).claimForRepeat(any(), anyShort(), any());
    }

    // --- access-changed mail (downgrade / revoke) -----------------------------------------------

    private static ShareChangeNotification changeNotification() {
        return new ShareChangeNotification(
                ROW, "r@test.com", "o@test.com", "Photos", "s3://bucket/prefix/", SharePermission.READ, false);
    }

    /**
     * The ACCEPTED gate lives inside {@link ShareRecipientService#recordChangeAttemptIfAccepted}.
     * Unlike the grant path, nothing was claimed exclusively, so there is nothing to release.
     */
    @Test
    void doesNotSendAnAccessChangedMailUnlessAccepted() {
        when(recipients.recordChangeAttemptIfAccepted(ROW)).thenReturn(false);

        service.notifyOnChange(changeNotification());

        verify(mailer, never()).sendAccessChanged(any());
        verify(recipients, never()).recordChangeSent(any());
        verify(recipients, never()).releaseClaim(any());
    }

    @Test
    void sendsAndRecordsTheAccessChangedOutcome() {
        when(recipients.recordChangeAttemptIfAccepted(ROW)).thenReturn(true);

        service.notifyOnChange(changeNotification());

        verify(mailer).sendAccessChanged(any());
        verify(recipients).recordChangeSent(ROW);
        verify(sends).save(any());
        // notifyStatus/notifiedAt describe the invitation's own delivery; an access-changed mail
        // must never touch either.
        verify(recipients, never()).recordSent(any());
    }

    @Test
    void anAccessChangedMailIsSuppressedByTheGlobalBudgetBeforeCountingAnAttempt() {
        when(sends.countBySentAtAfter(any())).thenReturn(100L);

        service.notifyOnChange(changeNotification());

        verify(mailer, never()).sendAccessChanged(any());
        verify(recipients, never()).recordChangeAttemptIfAccepted(any());
        verify(mailer).sendSuppressionDigest("support@test.com", 100L);
    }

    @Test
    void anAccessChangedProviderFailureRecordsNoDelivery() {
        when(recipients.recordChangeAttemptIfAccepted(ROW)).thenReturn(true);
        doThrow(new EmailDeliveryException("boom", null)).when(mailer).sendAccessChanged(any());

        service.notifyOnChange(changeNotification());

        // The attempt is already counted; a failure must not count a delivered mail.
        verify(recipients, never()).recordChangeSent(any());
        verify(sends, never()).save(any());
    }

    /**
     * The bug this path used to have: a status-based exclusive claim made a second, genuinely
     * different access-changed event on the same row lose to a first one still in flight. Nothing
     * here plays that role any more — two calls each dispatch independently.
     */
    @Test
    void twoAccessChangedEventsOnTheSameRowEachSendIndependently() {
        when(recipients.recordChangeAttemptIfAccepted(ROW)).thenReturn(true);

        service.notifyOnChange(changeNotification());
        service.notifyOnChange(changeNotification());

        verify(mailer, times(2)).sendAccessChanged(any());
        verify(recipients, times(2)).recordChangeSent(ROW);
    }
}
