package com.streamvessel.be.mcp.oauth;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class TrustedRedirectUriMailerTest {

    private final EmailSender emailSender = mock(EmailSender.class);
    private final TrustedRedirectUriMailer mailer = new TrustedRedirectUriMailer(
            emailSender, new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""), HTTPS_APP_STREAMVESSEL_TEST + "/");

    private String sent(String uri) {
        mailer.added("ada@example.com", uri, Instant.parse("2026-11-03T10:15:00Z"));
        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender).send(eq("ada@example.com"), anyString(), html.capture());
        return html.getValue();
    }

    @Test
    void leadsWithTheHostAndSaysWhenAndToWhichAccount() {
        String html = sent("https://my-agent.example/oauth/callback");

        assertThat(html).contains("<strong>my-agent.example</strong> can now ask");
        assertThat(html).contains("3 Nov 2026 at 10:15 UTC, to ada@example.com");
        assertThat(html).contains("<a href=\"" + HTTPS_APP_STREAMVESSEL_TEST + "/mcp\">MCP page</a>");
    }

    /** A mail client links a bare https:// address; this one names the host the user may have been phished into trusting. */
    @Test
    void theFullAddressIsNeverALink() {
        String html = sent("https://my-agent.example/oauth/callback");

        assertThat(html).contains("https:&#8203;//my-agent.example/oauth/callback");
        assertThat(html).doesNotContain("https://my-agent.example");
    }

    @Test
    void theAddressIsEscaped() {
        String html = sent("https://my-agent.example/cb?x=<img src=x>");

        assertThat(html).doesNotContain("<img src=x>");
        assertThat(html).contains("&lt;img src=x&gt;");
    }

    @Test
    void aFailedSendDoesNotFailTheChange() {
        doThrow(new IllegalStateException("smtp down")).when(emailSender).send(anyString(), anyString(), anyString());

        assertThatCode(() -> mailer.added("ada@example.com", "https://my-agent.example/cb", Instant.now()))
                .doesNotThrowAnyException();
    }
}
