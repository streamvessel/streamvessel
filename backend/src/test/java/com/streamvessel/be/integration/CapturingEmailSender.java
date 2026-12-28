package com.streamvessel.be.integration;

import com.streamvessel.be.email.Attachment;
import com.streamvessel.be.email.EmailSender;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Captures the email so a test can use the code and link the user would have received. Reading
 * them out of the mail is the point: both are stored hashed, so a test that went to the database
 * would be exercising something other than the delivered login.
 */
public class CapturingEmailSender implements EmailSender {

    private static final Pattern CODE = Pattern.compile("<strong>(\\d{6})</strong>");
    private static final Pattern TOKEN = Pattern.compile("token=([A-Za-z0-9_\\-%]+)\"");

    public record Sent(
            String to,
            String subject,
            String html,
            String text,
            String replyTo,
            String from,
            List<Attachment> attachments) {}

    private final List<Sent> sent = new ArrayList<>();

    @Override
    public synchronized void send(
            String to,
            String subject,
            String htmlBody,
            String textBody,
            String replyTo,
            String from,
            List<Attachment> attachments) {
        sent.add(new Sent(to, subject, htmlBody, textBody, replyTo, from, attachments));
    }

    public synchronized void clear() {
        sent.clear();
    }

    public synchronized Sent last() {
        if (sent.isEmpty()) {
            throw new AssertionError("no email was sent");
        }
        return sent.get(sent.size() - 1);
    }

    public synchronized int count() {
        return sent.size();
    }

    public synchronized long countTo(String to) {
        return sent.stream().filter(mail -> mail.to().equals(to)).count();
    }

    public String lastCode() {
        return group(CODE, last().html(), "code");
    }

    public String lastLinkToken() {
        return URLDecoder.decode(group(TOKEN, last().html(), "link token"), StandardCharsets.UTF_8);
    }

    private String group(Pattern pattern, String html, String what) {
        Matcher matcher = pattern.matcher(html);
        if (!matcher.find()) {
            throw new AssertionError("no " + what + " in email body:\n" + html);
        }
        return matcher.group(1);
    }
}
