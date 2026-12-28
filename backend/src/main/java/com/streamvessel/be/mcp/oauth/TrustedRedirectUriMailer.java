package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.email.MailText;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Tells the user an app address was trusted on their account, as a new SSH key is announced: the
 * one after-the-fact signal for someone talked into adding it.
 */
@Slf4j
@Component
@Profile("server")
class TrustedRedirectUriMailer {

    private static final String SUBJECT = "An app can now sign in to your Stream Vessel account";
    private static final DateTimeFormatter WHEN = DateTimeFormatter.ofPattern(
                    "d MMM yyyy 'at' HH:mm 'UTC'", Locale.ENGLISH)
            .withZone(ZoneOffset.UTC);

    private final EmailSender emailSender;
    private final EmailShell shell;
    private final String baseUrl;

    TrustedRedirectUriMailer(
            EmailSender emailSender, EmailShell shell, @Value("${app.front-end.base-url}") String baseUrl) {
        this.emailSender = emailSender;
        this.shell = shell;
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    /**
     * Leads with the host, the part a person recognises. The full address follows with a zero-width
     * space after the scheme, so a mail client does not turn it into a link to the very host a
     * phished user was talked into trusting. Never fails the change: the address is already trusted,
     * and the activity log has it.
     */
    void added(String email, String uri, Instant at) {
        String html = """
                <p><strong>%s</strong> can now ask for access to your storage when an app signs in from it.</p>
                <p style="margin:0 0 4px 0;color:#59636e;">Full address</p>
                <p style="margin:0 0 14px 0;">%s</p>
                <p style="margin:0 0 4px 0;color:#59636e;">Added</p>
                <p style="margin:0 0 14px 0;">%s, to %s</p>
                <p>If you added it, there is nothing to do.</p>
                <p>If you didn't, remove it now under Trusted app addresses on the
                <a href="%s/mcp">MCP page</a>. That also disconnects any app that signed in through it.</p>
                """.formatted(
                        MailText.escapeOrDash(RedirectUriPolicy.hostOf(uri)),
                        MailText.escapeOrDash(uri).replaceFirst("://", ":&#8203;//"),
                        WHEN.format(at),
                        MailText.escapeOrDash(email),
                        baseUrl);
        try {
            emailSender.send(email, SUBJECT, shell.wrap(html));
        } catch (RuntimeException e) {
            log.warn("Trusted redirect URI email could not be sent", e);
        }
    }
}
