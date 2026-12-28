package com.streamvessel.be.email;

import jakarta.mail.MessagingException;
import jakarta.mail.internet.MimeMessage;
import java.io.UnsupportedEncodingException;
import java.net.IDN;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Properties;
import java.util.StringJoiner;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.mail.MailException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;

/** Sends through any SMTP relay, so email login works on a server with no account at a mail API. */
public class SmtpEmailSender implements EmailSender {

    // Per socket read and write, not per message: one message is several round trips.
    static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    static final Duration IO_TIMEOUT = Duration.ofSeconds(10);

    private final JavaMailSender mailSender;
    private final EmailProperties properties;

    public SmtpEmailSender(JavaMailSender mailSender, EmailProperties properties) {
        this.mailSender = mailSender;
        this.properties = properties;
    }

    /**
     * The connection to the relay. A missing host fails startup rather than every later send:
     * choosing this provider without saying where the relay is can only be a configuration mistake.
     */
    static JavaMailSenderImpl transport(EmailProperties.Smtp smtp) {
        if (smtp == null || smtp.host() == null || smtp.host().isBlank()) {
            throw new IllegalStateException("app.email.provider=smtp needs app.email.smtp.host");
        }
        EmailProperties.SmtpSecurity security =
                smtp.security() == null ? EmailProperties.SmtpSecurity.STARTTLS : smtp.security();
        boolean authenticated = smtp.username() != null && !smtp.username().isBlank();

        JavaMailSenderImpl transport = new JavaMailSenderImpl();
        transport.setHost(smtp.host().strip());
        transport.setPort(smtp.port() == null ? security.defaultPort : smtp.port());
        if (authenticated) {
            transport.setUsername(smtp.username());
            transport.setPassword(smtp.password());
        }

        Properties mail = transport.getJavaMailProperties();
        mail.put("mail.smtp.auth", String.valueOf(authenticated));
        mail.put("mail.smtp.connectiontimeout", String.valueOf(CONNECT_TIMEOUT.toMillis()));
        mail.put("mail.smtp.timeout", String.valueOf(IO_TIMEOUT.toMillis()));
        mail.put("mail.smtp.writetimeout", String.valueOf(IO_TIMEOUT.toMillis()));
        switch (security) {
            case STARTTLS -> {
                // Required, not just enabled — see docs/design-notes/passwordless-login.md.
                mail.put("mail.smtp.starttls.enable", "true");
                mail.put("mail.smtp.starttls.required", "true");
            }
            case SSL -> mail.put("mail.smtp.ssl.enable", "true");
            case NONE -> {}
        }
        if (security != EmailProperties.SmtpSecurity.NONE) {
            mail.put("mail.smtp.ssl.checkserveridentity", "true");
        }
        return transport;
    }

    /** Domain as punycode; a non-ASCII local part is refused. Why: docs/design-notes/passwordless-login.md. */
    static String asciiAddress(String address) {
        int at = address.lastIndexOf('@');
        String local = at < 0 ? address : address.substring(0, at);
        if (!StandardCharsets.US_ASCII.newEncoder().canEncode(local)) {
            throw new EmailDeliveryException("SMTP cannot address a non-ASCII mailbox name", null);
        }
        if (at < 0) {
            return address;
        }
        StringJoiner domain = new StringJoiner(".");
        for (String label : address.substring(at + 1).split("\\.", -1)) {
            domain.add(asciiLabel(label));
        }
        return local + "@" + domain;
    }

    /**
     * One label at a time, so an ASCII label (punycode included) is never touched. IDNA2003 maps
     * some characters before encoding (ß to ss, for one), which names a different domain; only a
     * conversion that round-trips is the same one. The input is composed (NFC) and lower-cased, the
     * conversion's output is not: a letter it leaves upper case, or a final sigma it turns into
     * sigma, does not match.
     */
    private static String asciiLabel(String label) {
        if (StandardCharsets.US_ASCII.newEncoder().canEncode(label)) {
            return label;
        }
        String ascii;
        try {
            ascii = IDN.toASCII(label, IDN.ALLOW_UNASSIGNED);
        } catch (IllegalArgumentException e) {
            throw new EmailDeliveryException("SMTP cannot address this domain", e);
        }
        String expected = Normalizer.normalize(label, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
        if (!IDN.toUnicode(ascii, IDN.ALLOW_UNASSIGNED).equals(expected)) {
            throw new EmailDeliveryException("SMTP cannot address this domain without changing it", null);
        }
        return ascii;
    }

    /** A reply-to is optional, so one SMTP cannot carry is left off rather than failing the message. */
    private static String optionalAsciiAddress(String address) {
        if (address == null || address.isBlank()) {
            return null;
        }
        try {
            return asciiAddress(address);
        } catch (EmailDeliveryException e) {
            return null;
        }
    }

    @Override
    public void send(
            String to,
            String subject,
            String htmlBody,
            String textBody,
            String replyTo,
            String from,
            List<Attachment> attachments) {
        try {
            MimeMessage message = mailSender.createMimeMessage();
            MimeMessageHelper helper = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
            helper.setFrom(asciiAddress(properties.senderAddress(from)), properties.senderName());
            helper.setTo(asciiAddress(to));
            String asciiReplyTo = optionalAsciiAddress(replyTo);
            if (asciiReplyTo != null) {
                helper.setReplyTo(asciiReplyTo);
            }
            helper.setSubject(subject);
            helper.setText(textBody, htmlBody);
            for (Attachment attachment : attachments) {
                helper.addAttachment(
                        attachment.filename(), new ByteArrayResource(attachment.content()), attachment.contentType());
            }
            mailSender.send(message);
        } catch (MessagingException | MailException | UnsupportedEncodingException e) {
            throw new EmailDeliveryException("The SMTP relay did not take the message", e);
        }
    }
}
