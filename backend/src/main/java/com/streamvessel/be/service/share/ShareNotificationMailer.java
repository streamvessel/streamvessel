package com.streamvessel.be.service.share;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.email.MailText;
import com.streamvessel.be.repository.entity.SharePermission;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The recipient's notification.
 *
 * <p>Every user-controlled value is HTML-escaped and interpolated into element content only —
 * {@code connectionName}, {@code ownerEmail} and {@code recipientEmail} are all sharer-chosen
 * free text. The single
 * attribute interpolation is the link's {@code href}, whose value comes from configuration and
 * never from a caller; putting a user-controlled value in an attribute would need URL-context
 * encoding and invalidates that argument.
 *
 * <p>One template regardless of whether the recipient has an account: sign-in and sign-up are the
 * same flow, and branching here would tell the sharer through the mail who has an account.
 */
@Component
public class ShareNotificationMailer {

    /** Bounds the phishing surface a sharer-chosen name presents in a stranger's inbox. */
    private final EmailSender emailSender;

    private final String baseUrl;
    private final EmailShell shell;
    private final String notificationsFrom;

    public ShareNotificationMailer(
            EmailSender emailSender,
            @Value("${app.front-end.base-url}") String baseUrl,
            EmailShell shell,
            @Value("${app.email.notifications-from}") String notificationsFrom) {
        this.emailSender = emailSender;
        this.baseUrl = MailText.linkBase(baseUrl);
        this.shell = shell;
        this.notificationsFrom = notificationsFrom;
    }

    public void send(ShareNotification notification) {
        boolean uploadOnly = notification.permission() == SharePermission.WRITE_ONLY;
        String html = """
                <p><strong>%s</strong> %s</p>
                <p style="margin:0 0 4px 0;color:#59636e;">Connection</p>
                <p style="margin:0 0 14px 0;"><strong>%s</strong></p>
                <p style="margin:0 0 4px 0;color:#59636e;">Access to</p>
                <p style="margin:0 0 14px 0;"><strong>%s</strong></p>
                <p>%s</p>
                <p><a href="%s/s3-connections?tab=shared">Review the invitation</a></p>
                <p><strong>Sign in as %s.</strong> The invitation is tied to that address, so signing
                in with a different one will not find it.</p>
                <p>Nothing happens until you accept. The storage keys are never shared with you, your
                access would be limited to what is listed above, and you can leave at any time.</p>
                <p>If you weren't expecting this, ignore this email or decline the invitation —
                nothing on your own account changes either way.</p>
                """.formatted(
                        MailText.escapeOrDash(notification.ownerEmail()),
                        uploadOnly
                                ? "would like you to upload files to their storage on Stream Vessel."
                                : "would like to share storage with you on Stream Vessel.",
                        MailText.escapeOrDash(MailText.truncateName(notification.connectionName())),
                        MailText.escapeOrDash(notification.scope()),
                        whatTheyCouldDo(notification.permission()),
                        baseUrl,
                        MailText.escapeOrDash(notification.recipientEmail()));

        // Reply-to only here: the sharer's address is already in the body above, so this leaks
        // nothing new, and it gives "what is this?" somewhere to go.
        emailSender.sendWithReplyTo(
                notification.recipientEmail(),
                MailText.subjectName(notification.ownerEmail())
                        + (uploadOnly ? " asks you to upload files" : " wants to share storage with you"),
                shell.wrap(html),
                MailText.replyToAddress(notification.ownerEmail()),
                notificationsFrom);
    }

    /**
     * A sentence rather than the level's name. The app shows Read only, Upload only, Read and write
     * and Full, but none of those reads as anything to someone who has never used the product.
     */
    private static String whatTheyCouldDo(SharePermission permission) {
        if (permission == SharePermission.WRITE_ONLY) {
            return "You would be able to upload files there. You would not see, open or change what is already there.";
        }
        if (permission == SharePermission.WRITE) {
            return "You would be able to view, download and upload files there.";
        }
        if (permission == SharePermission.FULL) {
            return "You would have full access there, including deleting files.";
        }
        return "You would be able to view and download files there.";
    }

    /**
     * A downgrade or a revoke, for a recipient who has already accepted. One template covers both,
     * branching on {@code scope} being null — that is exactly the case where the pair's access to
     * the connection is gone entirely, so there is no scope left to name — so there is one place to
     * keep the two mails' shared shell and address handling in sync rather than two.
     */
    public void sendAccessChanged(ShareChangeNotification notification) {
        boolean removedEntirely = notification.scope() == null;
        String html = removedEntirely
                ? """
                  <p><strong>%s</strong> has removed your access to <strong>%s</strong>.</p>
                  """.formatted(
                                MailText.escapeOrDash(notification.ownerEmail()),
                                MailText.escapeOrDash(MailText.truncateName(notification.connectionName())))
                : """
                  <p><strong>%s</strong> has changed your access to <strong>%s</strong>.</p>
                  <p>%s</p>
                  """.formatted(
                                MailText.escapeOrDash(notification.ownerEmail()),
                                MailText.escapeOrDash(notification.scope()),
                                whatTheyCanDoNow(notification.newPermission(), notification.narrowerScopeSurvives()));

        // Reply-to for the same reason as the invitation: the owner's address is already in the
        // body, so this leaks nothing new and gives "why?" somewhere to go.
        emailSender.sendWithReplyTo(
                notification.recipientEmail(),
                MailText.subjectName(notification.ownerEmail())
                        + (removedEntirely
                                ? " removed your access to shared storage"
                                : " changed your access to shared storage"),
                shell.wrap(html),
                MailText.replyToAddress(notification.ownerEmail()),
                notificationsFrom);
    }

    /**
     * The same three sentences {@link #whatTheyCouldDo} uses for the invitation, in the present
     * tense: this recipient already has the access, rather than being asked to accept it. Null
     * means the touched scope itself now grants nothing, even though the pair's access elsewhere on
     * the connection survives.
     *
     * <p>{@code narrowerScopeSurvives} names the one case the sentence above cannot cover on its
     * own: a folder <em>inside</em> the touched scope, shared with this recipient separately, that
     * this change did not touch. Without calling that out, "no longer have any access there" (or a
     * lower level "there") reads as covering everything under the named scope, which would overstate
     * what changed.
     */
    private static String whatTheyCanDoNow(SharePermission permission, boolean narrowerScopeSurvives) {
        String base = accessAtTouchedScope(permission);
        if (!narrowerScopeSurvives) {
            return permission == null ? base + " The rest of what was shared with you is unaffected." : base;
        }
        return base
                + (permission == null
                        ? " A narrower folder inside it is shared with you separately, and you still have"
                                + " access there."
                        : " A narrower folder inside it is shared with you separately, at a higher level"
                                + " than that.");
    }

    private static String accessAtTouchedScope(SharePermission permission) {
        if (permission == null) {
            return "You no longer have any access there.";
        }
        if (permission == SharePermission.WRITE_ONLY) {
            return "You can now upload files there. You can't see, open or change what is already there.";
        }
        if (permission == SharePermission.WRITE) {
            return "You can now view, download and upload files there.";
        }
        if (permission == SharePermission.FULL) {
            return "You now have full access there, including deleting files.";
        }
        return "You can now view and download files there.";
    }

    /** One message per window, so support learns the budget is suppressing real notifications. */
    public void sendSuppressionDigest(String inbox, long sentThisWindow) {
        emailSender.send(inbox, "[share] notification budget exceeded", """
                <p>The share-notification mail budget is exhausted for this window.</p>
                <p>%d notifications have been sent in the last hour; further grants are stored
                without notifying the recipient, and their owners see notifyStatus PENDING.</p>
                """.formatted(sentThisWindow));
    }

    public void sendNewRecipientAlarm(String inbox, long createdThisWindow) {
        emailSender.send(inbox, "[share] new-recipient rate alarm", """
                <p>%d share recipients were created in the last hour, above the alarm threshold.</p>
                <p>Grants are deliberately still being accepted — this ceiling never refuses.</p>
                """.formatted(createdThisWindow));
    }
}
