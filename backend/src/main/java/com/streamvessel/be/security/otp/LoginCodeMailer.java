package com.streamvessel.be.security.otp;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
public class LoginCodeMailer {

    private static final String SUBJECT = "Your Stream Vessel sign-in link";

    private final EmailSender emailSender;
    private final MagicLinkBuilder magicLinkBuilder;
    private final OtpProperties properties;
    private final EmailShell shell;

    /** One email, two ways in: the link for desktop, the code when the link would open elsewhere. */
    public void send(String email, String code, String linkToken) {
        String link = magicLinkBuilder.buildLoginLink(linkToken);
        String html = """
                <p>Sign in to Stream Vessel:</p>
                <p><a href="%s">Sign in</a></p>
                <p>Or enter this code: <strong>%s</strong></p>
                <p>It expires in %s. If you didn't ask to sign in, ignore this email.</p>
                """.formatted(link, code, expiryText());
        emailSender.send(email, SUBJECT, shell.wrap(html));
    }

    /** Read from the same TTL the challenge row is stamped with, so the two cannot drift apart. */
    private String expiryText() {
        long minutes = Duration.ofSeconds(properties.ttlSeconds()).toMinutes();
        if (minutes < 1) {
            return properties.ttlSeconds() + " seconds";
        }
        return minutes == 1 ? "1 minute" : minutes + " minutes";
    }
}
