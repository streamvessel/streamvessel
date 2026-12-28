package com.streamvessel.be.service.share;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class ShareNotificationMailerTest {

    private static final String NOTIFICATIONS_FROM = "notifications@streamvessel.test";

    private final EmailSender emailSender = mock(EmailSender.class);
    private final ShareNotificationMailer mailer = new ShareNotificationMailer(
            emailSender,
            HTTPS_APP_STREAMVESSEL_TEST + "/",
            new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""),
            NOTIFICATIONS_FROM);

    private static ShareNotification notification(String connectionName) {
        return notification(connectionName, SharePermission.READ);
    }

    private static ShareNotification notification(String connectionName, SharePermission permission) {
        return new ShareNotification(
                UUID.randomUUID(),
                (short) 0,
                InvitationMail.FIRST_INVITATION,
                "r@test.com",
                "owner@test.com",
                connectionName,
                "s3://bucket/prefix/",
                permission);
    }

    /** The invitation is the one caller of {@code sendWithReplyTo}. */
    private String sentHtml() {
        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender).sendWithReplyTo(anyString(), anyString(), html.capture(), anyString(), anyString());
        return html.getValue();
    }

    @Test
    void escapesTheSharerChosenConnectionName() {
        mailer.send(notification("<img src=x onerror=alert(1)>"));

        assertThat(sentHtml()).doesNotContain("<img src=x").contains("&lt;img");
    }

    @Test
    void namesTheSharerAndTheScope() {
        mailer.send(notification("Photos"));

        assertThat(sentHtml())
                .contains("owner@test.com")
                .contains("Photos")
                .contains("s3://bucket/prefix/")
                // Trailing slash trimmed, so the link never doubles it.
                .contains("href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "/s3-connections?tab=shared\"");
    }

    @Test
    void truncatesAnOverlongConnectionName() {
        mailer.send(notification("x".repeat(500)));

        assertThat(sentHtml()).contains("x".repeat(100)).doesNotContain("x".repeat(101));
    }

    @Test
    void goesToTheRecipientAndNamesTheSharerInTheSubject() {
        mailer.send(notification("Photos"));

        verify(emailSender)
                .sendWithReplyTo(
                        eq("r@test.com"),
                        eq("owner@test.com wants to share storage with you"),
                        anyString(),
                        anyString(),
                        anyString());
    }

    @Test
    void anUploadOnlyInvitationAsksForFilesRatherThanOfferingStorage() {
        mailer.send(new ShareNotification(
                UUID.randomUUID(),
                (short) 0,
                InvitationMail.FIRST_INVITATION,
                "r@test.com",
                "owner@test.com",
                "Photos",
                "s3://bucket/drop/",
                SharePermission.WRITE_ONLY));

        verify(emailSender)
                .sendWithReplyTo(
                        eq("r@test.com"),
                        eq("owner@test.com asks you to upload files"),
                        anyString(),
                        anyString(),
                        anyString());
        assertThat(sentHtml())
                .contains("would like you to upload files to their storage")
                .contains("You would not see, open or change what is already there.");
    }

    @Test
    void setsReplyToToTheOwnersAddress() {
        mailer.send(notification("Photos"));

        ArgumentCaptor<String> replyTo = ArgumentCaptor.forClass(String.class);
        verify(emailSender).sendWithReplyTo(anyString(), anyString(), anyString(), replyTo.capture(), anyString());
        assertThat(replyTo.getValue()).isEqualTo("owner@test.com");
    }

    @Test
    void omitsAReplyToWhenTheOwnerEmailIsBlank() {
        ShareNotification blankOwner = new ShareNotification(
                UUID.randomUUID(),
                (short) 0,
                InvitationMail.FIRST_INVITATION,
                "r@test.com",
                " ",
                "Photos",
                "s3://bucket/prefix/",
                SharePermission.READ);

        mailer.send(blankOwner);

        ArgumentCaptor<String> replyTo = ArgumentCaptor.forClass(String.class);
        verify(emailSender).sendWithReplyTo(anyString(), anyString(), anyString(), replyTo.capture(), anyString());
        assertThat(replyTo.getValue()).isNull();
    }

    @Test
    void sendsFromTheNotificationsAddress() {
        mailer.send(notification("Photos"));

        ArgumentCaptor<String> from = ArgumentCaptor.forClass(String.class);
        verify(emailSender).sendWithReplyTo(anyString(), anyString(), anyString(), anyString(), from.capture());
        assertThat(from.getValue()).isEqualTo(NOTIFICATIONS_FROM);
    }

    @Test
    void isDrawnInTheShellAndNamesTheProductWithASpace() {
        mailer.send(notification("Photos"));

        assertThat(sentHtml())
                .startsWith("<!doctype html>")
                .contains("would like to share storage with you on Stream Vessel")
                .doesNotContain("StreamVessel");
    }

    @Test
    void supportMailIsNotDrawnInTheShell() {
        mailer.sendSuppressionDigest("support@test.com", 120);
        mailer.sendNewRecipientAlarm("support@test.com", 700);

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender, times(2)).send(anyString(), anyString(), html.capture());
        assertThat(html.getAllValues()).allSatisfy(body -> assertThat(body).startsWith("<p>"));
    }

    @Test
    void supportMailNeverCarriesAReplyTo() {
        mailer.sendSuppressionDigest("support@test.com", 120);
        mailer.sendNewRecipientAlarm("support@test.com", 700);

        verify(emailSender, never()).sendWithReplyTo(any(), any(), any(), any(), any());
    }

    @Test
    void namesTheAddressTheInvitationIsTiedTo() {
        mailer.send(notification("Photos"));

        // The whole phrase, not the address: "owner@test.com" ends with "r@test.com", so a bare
        // substring check passes on the sharer's address and proves nothing.
        assertThat(sentHtml()).contains("Sign in as r@test.com");
    }

    @Test
    void escapesTheRecipientAddress() {
        ShareNotification injected = new ShareNotification(
                UUID.randomUUID(),
                (short) 0,
                InvitationMail.FIRST_INVITATION,
                "<img src=x onerror=alert(1)>@test.com",
                "owner@test.com",
                "Photos",
                "s3://bucket/prefix/",
                SharePermission.READ);

        mailer.send(injected);

        assertThat(sentHtml()).doesNotContain("<img src=x").contains("&lt;img");
    }

    @Test
    void asksRatherThanAnnouncing() {
        mailer.send(notification("Photos"));

        verify(emailSender)
                .sendWithReplyTo(
                        anyString(),
                        eq("owner@test.com wants to share storage with you"),
                        anyString(),
                        anyString(),
                        anyString());
        assertThat(sentHtml()).contains("would like to share").contains("Nothing happens until you accept");
    }

    @Test
    void saysWhatTheRecipientWouldBeAbleToDoRatherThanNamingALevel() {
        assertThat(htmlFor(SharePermission.READ)).contains("view and download").doesNotContain("READ");
        assertThat(htmlFor(SharePermission.WRITE)).contains("upload").doesNotContain("WRITE");
        assertThat(htmlFor(SharePermission.FULL)).contains("deleting files").doesNotContain("FULL");
    }

    /** A fresh sender per level: the shared one would hold three sends and verify() would refuse. */
    private static String htmlFor(SharePermission permission) {
        EmailSender sender = mock(EmailSender.class);
        new ShareNotificationMailer(
                        sender,
                        HTTPS_APP_STREAMVESSEL_TEST + "/",
                        new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""),
                        NOTIFICATIONS_FROM)
                .send(notification("Photos", permission));

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(sender).sendWithReplyTo(anyString(), anyString(), html.capture(), anyString(), anyString());
        return html.getValue();
    }

    @Test
    void linksToWhereTheInvitationIsAnswered() {
        mailer.send(notification("Photos"));

        assertThat(sentHtml()).contains("href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "/s3-connections?tab=shared\"");
    }

    // --- access changed: revoked and downgraded -------------------------------------------------

    private static ShareChangeNotification revoked(String connectionName) {
        return new ShareChangeNotification(
                UUID.randomUUID(), "r@test.com", "owner@test.com", connectionName, null, null, false);
    }

    private static ShareChangeNotification changed(String scope, SharePermission newPermission) {
        return changed(scope, newPermission, false);
    }

    private static ShareChangeNotification changed(
            String scope, SharePermission newPermission, boolean narrowerScopeSurvives) {
        return new ShareChangeNotification(
                UUID.randomUUID(),
                "r@test.com",
                "owner@test.com",
                "Photos",
                scope,
                newPermission,
                narrowerScopeSurvives);
    }

    private String sentChangedHtml() {
        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender).sendWithReplyTo(anyString(), anyString(), html.capture(), anyString(), anyString());
        return html.getValue();
    }

    @Test
    void aRevokeNamesTheOwnerAndSaysAccessWasRemoved() {
        mailer.sendAccessChanged(revoked("Photos"));

        assertThat(sentChangedHtml())
                .contains("owner@test.com")
                .contains("Photos")
                .contains("removed your access");
    }

    @Test
    void aDowngradeNamesTheOwnerAndTheScopeAndSaysAccessChanged() {
        mailer.sendAccessChanged(changed("s3://bucket/prefix/", SharePermission.READ));

        assertThat(sentChangedHtml())
                .contains("owner@test.com")
                .contains("s3://bucket/prefix/")
                .contains("changed your access");
    }

    @Test
    void theChangedMailSaysWhatTheRecipientCanDoNowRatherThanNamingALevel() {
        assertThat(htmlForChange(SharePermission.READ))
                .contains("view and download")
                .doesNotContain("READ");
        assertThat(htmlForChange(SharePermission.WRITE)).contains("upload").doesNotContain("WRITE");
        assertThat(htmlForChange(SharePermission.FULL))
                .contains("deleting files")
                .doesNotContain("FULL");
    }

    /** Null is the touched scope granting nothing now, even though the pair's access survives
     *  elsewhere on the connection — distinct from {@code revoked}, which is nothing anywhere. */
    @Test
    void theChangedMailSaysNoLongerHasAccessWhenTheTouchedScopeNowGrantsNothing() {
        assertThat(htmlForChange(null)).contains("no longer have any access there");
    }

    /** Present tense throughout: the recipient already has this access, unlike the invitation's
     *  conditional "would be able to". */
    @Test
    void theChangedMailUsesPresentTenseUnlikeTheInvitation() {
        assertThat(htmlForChange(SharePermission.READ)).doesNotContain("would");
    }

    // --- partial survival: a narrower scope inside the touched one survives ---------------------

    /**
     * Without this, "no longer have any access there" reads as covering everything under the named
     * scope — untrue when a narrower folder inside it is still separately shared.
     */
    @Test
    void theRemovalMailNamesTheSurvivingNarrowerFolderWhenOneExists() {
        assertThat(htmlForChange(null, true))
                .contains("no longer have any access there")
                .contains("narrower folder inside it");
    }

    @Test
    void theRemovalMailOmitsAnySurvivorNoteWhenNothingSurvivesInside() {
        assertThat(htmlForChange(null, false)).doesNotContain("narrower folder");
    }

    /** Same overstatement risk on a downgrade: the lower level named for the touched scope must not
     *  read as also applying to a narrower folder inside it that kept its own, higher level. */
    @Test
    void theDowngradeMailNamesTheSurvivingNarrowerFolderWhenOneExists() {
        assertThat(htmlForChange(SharePermission.READ, true))
                .contains("view and download")
                .contains("narrower folder inside it")
                .contains("at a higher level than that");
    }

    /**
     * A surviving folder keeps its own grant, but its effective level can still fall with the scope
     * above it — a folder granted WRITE under a scope going FULL to READ drops from FULL to WRITE.
     * Calling it unaffected would be false; all the mail may claim is that it is higher than the
     * level just named.
     */
    @Test
    void noMailCallsASurvivingNarrowerFolderUnaffected() {
        assertThat(htmlForChange(SharePermission.READ, true)).doesNotContain("unaffected");
        assertThat(htmlForChange(null, true)).doesNotContain("unaffected");
    }

    @Test
    void theDowngradeMailOmitsAnySurvivorNoteWhenNothingSurvivesInside() {
        assertThat(htmlForChange(SharePermission.READ, false)).doesNotContain("narrower folder");
    }

    private static String htmlForChange(SharePermission permission) {
        return htmlForChange(permission, false);
    }

    private static String htmlForChange(SharePermission permission, boolean narrowerScopeSurvives) {
        EmailSender sender = mock(EmailSender.class);
        new ShareNotificationMailer(
                        sender,
                        HTTPS_APP_STREAMVESSEL_TEST + "/",
                        new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""),
                        NOTIFICATIONS_FROM)
                .sendAccessChanged(changed("s3://bucket/prefix/", permission, narrowerScopeSurvives));

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(sender).sendWithReplyTo(anyString(), anyString(), html.capture(), anyString(), anyString());
        return html.getValue();
    }

    @Test
    void aRevokeAndADowngradeGoToTheRecipientWithReplyToTheOwnerAndTheNotificationsFromAddress() {
        mailer.sendAccessChanged(revoked("Photos"));

        verify(emailSender)
                .sendWithReplyTo(
                        eq("r@test.com"), anyString(), anyString(), eq("owner@test.com"), eq(NOTIFICATIONS_FROM));
    }

    @Test
    void escapesTheSharerChosenConnectionNameInTheChangedMail() {
        mailer.sendAccessChanged(revoked("<img src=x onerror=alert(1)>"));

        assertThat(sentChangedHtml()).doesNotContain("<img src=x").contains("&lt;img");
    }

    @Test
    void escapesTheScopeInTheChangedMail() {
        mailer.sendAccessChanged(changed("<img src=x onerror=alert(1)>", SharePermission.READ));

        assertThat(sentChangedHtml()).doesNotContain("<img src=x").contains("&lt;img");
    }

    @Test
    void aRevokeAndAChangeUseDifferentSubjects() {
        mailer.sendAccessChanged(revoked("Photos"));
        ArgumentCaptor<String> revokedSubject = ArgumentCaptor.forClass(String.class);
        verify(emailSender)
                .sendWithReplyTo(anyString(), revokedSubject.capture(), anyString(), anyString(), anyString());

        EmailSender changedSender = mock(EmailSender.class);
        new ShareNotificationMailer(
                        changedSender,
                        HTTPS_APP_STREAMVESSEL_TEST + "/",
                        new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""),
                        NOTIFICATIONS_FROM)
                .sendAccessChanged(changed("Photos", SharePermission.READ));
        ArgumentCaptor<String> changedSubject = ArgumentCaptor.forClass(String.class);
        verify(changedSender)
                .sendWithReplyTo(anyString(), changedSubject.capture(), anyString(), anyString(), anyString());

        assertThat(revokedSubject.getValue()).isNotEqualTo(changedSubject.getValue());
    }
}
