package com.streamvessel.be.assistant.versioning;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.email.MailText;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The owner's mail. Every user-controlled value is HTML-escaped into element content; the one
 * attribute, the link, comes from configuration. Reply-to is the recipient, whose address the owner
 * already shared with.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class VersioningRequestMailer {

    private final EmailSender emailSender;
    private final EmailShell shell;
    private final String baseUrl;
    private final String notificationsFrom;

    public VersioningRequestMailer(
            EmailSender emailSender,
            EmailShell shell,
            @Value("${app.front-end.base-url}") String baseUrl,
            @Value("${app.email.notifications-from}") String notificationsFrom) {
        this.emailSender = emailSender;
        this.shell = shell;
        this.baseUrl = MailText.linkBase(baseUrl);
        this.notificationsFrom = notificationsFrom;
    }

    void send(String ownerEmail, String requesterEmail, String connectionName, String bucket) {
        String html = """
                <p><strong>%s</strong> asks you to turn on versioning for a bucket you share with them.</p>
                <p style="margin:0 0 4px 0;color:#59636e;">Connection</p>
                <p style="margin:0 0 14px 0;"><strong>%s</strong></p>
                <p style="margin:0 0 4px 0;color:#59636e;">Bucket</p>
                <p style="margin:0 0 14px 0;"><strong>%s</strong></p>
                <p>With versioning on, files changed or deleted in the bucket keep their earlier versions,
                so a mistake made there can be undone. Versioning can be suspended later, but not removed,
                and earlier versions take storage until they are removed: automatically after 30 days,
                unless you choose another time when you turn it on.</p>
                <p><a href="%s/s3-connections">Open the connection's settings</a></p>
                <p>If you would rather not, dismiss the request there; nothing changes until you act.</p>
                """.formatted(
                        MailText.escapeOrDash(requesterEmail),
                        MailText.escapeOrDash(MailText.truncateName(connectionName)),
                        MailText.escapeOrDash(MailText.truncateName(bucket)),
                        baseUrl);
        emailSender.sendWithReplyTo(
                ownerEmail,
                MailText.subjectName(requesterEmail) + " asks you to turn on versioning",
                shell.wrap(html),
                MailText.replyToAddress(requesterEmail),
                notificationsFrom);
    }
}
