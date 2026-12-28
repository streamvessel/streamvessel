package com.streamvessel.be.security.otp;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class LoginCodeMailerTest {

    /**
     * The promise in the email and the row's expiry come from one number, so re-tuning the TTL
     * cannot leave the body claiming a lifetime the challenge no longer has.
     */
    @Test
    void theExpiryPromiseIsDerivedFromTheConfiguredTtl() {
        assertThat(bodyForTtlSeconds(600)).contains("expires in 10 minutes");
        assertThat(bodyForTtlSeconds(300)).contains("expires in 5 minutes");
        assertThat(bodyForTtlSeconds(60)).contains("expires in 1 minute");
        assertThat(bodyForTtlSeconds(45)).contains("expires in 45 seconds");
    }

    @Test
    void namesTheProductWithASpace() {
        EmailSender sender = mock(EmailSender.class);
        mailerOver(sender).send("user@example.com", "123456", "link-token");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(sender).send(eq("user@example.com"), eq("Your Stream Vessel sign-in link"), body.capture());
        assertThat(body.getValue()).doesNotContain("StreamVessel");
    }

    @Test
    void isDrawnInTheShell() {
        EmailSender sender = mock(EmailSender.class);
        mailerOver(sender).send("user@example.com", "123456", "link-token");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(sender).send(anyString(), anyString(), body.capture());
        assertThat(body.getValue()).startsWith("<!doctype html>");
    }

    @Test
    void neverSetsAReplyTo() {
        EmailSender sender = mock(EmailSender.class);
        mailerOver(sender).send("user@example.com", "123456", "link-token");

        verify(sender, never()).sendWithReplyTo(any(), any(), any(), any(), any());
    }

    private LoginCodeMailer mailerOver(EmailSender sender) {
        return new LoginCodeMailer(
                sender,
                new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST),
                new OtpProperties(600, (short) 5, 5, 20, 10, 3),
                new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""));
    }

    private String bodyForTtlSeconds(long ttlSeconds) {
        EmailSender sender = mock(EmailSender.class);
        LoginCodeMailer mailer = new LoginCodeMailer(
                sender,
                new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST),
                new OtpProperties(ttlSeconds, (short) 5, 5, 20, 10, 3),
                new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""));

        mailer.send("user@example.com", "123456", "link-token");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(sender).send(anyString(), anyString(), body.capture());
        return body.getValue();
    }
}
