package com.streamvessel.be.email;

import java.util.List;

/**
 * One method plus convenience defaults, so the provider stays swappable and login stays testable.
 *
 * <p>Every default derives the plain-text part with {@link MailText#toPlainText} from the exact
 * html string it is about to send, so implementations never have to build one by hand.
 */
public interface EmailSender {

    /**
     * {@code from} is the sender address to send as; {@code null} means the provider's configured
     * default ({@code app.email.from}). Callers that want a specific identity — the share
     * invitation — pass one explicitly rather than relying on the provider to decide.
     */
    void send(
            String to,
            String subject,
            String htmlBody,
            String textBody,
            String replyTo,
            String from,
            List<Attachment> attachments);

    default void send(String to, String subject, String htmlBody, List<Attachment> attachments) {
        send(to, subject, htmlBody, MailText.toPlainText(htmlBody), null, null, attachments);
    }

    default void send(String to, String subject, String htmlBody) {
        send(to, subject, htmlBody, List.of());
    }

    /**
     * The share invitation and the lead mail call this; in both the reply-to address is already in
     * the body, so it leaks nothing new. A sign-in code or other support mail has no reply-to and no
     * {@code from} override.
     */
    default void sendWithReplyTo(String to, String subject, String htmlBody, String replyTo, String from) {
        send(to, subject, htmlBody, MailText.toPlainText(htmlBody), replyTo, from, List.of());
    }
}
