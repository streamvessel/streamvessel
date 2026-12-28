package com.streamvessel.be.email;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.email.EmailProperties.Smtp;
import com.streamvessel.be.email.EmailProperties.SmtpSecurity;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import tools.jackson.databind.JsonNode;

/**
 * The SMTP sender against a real relay, built the way {@link EmailConfiguration} builds it. Mailpit
 * accepts mail over SMTP and hands it back over its HTTP API, so each test reads what actually
 * arrived rather than what the client meant to send.
 */
class SmtpEmailSenderIT {

    private static final int SMTP_PORT = 1025;
    private static final int API_PORT = 8025;

    // Pinned for reproducible builds (not "latest"). Shared by every test in the JVM, like MiniStack.
    private static final GenericContainer<?> MAILPIT = new GenericContainer<>("axllent/mailpit:v1.31.4")
            .withExposedPorts(SMTP_PORT, API_PORT)
            .withEnv("MP_SMTP_AUTH", "sv:secret")
            // The relay offers no STARTTLS, so signing in has to be allowed in plaintext.
            .withEnv("MP_SMTP_AUTH_ALLOW_INSECURE", "true")
            .waitingFor(Wait.forHttp("/readyz").forPort(API_PORT));

    static {
        MAILPIT.start();
    }

    private final RestClient api =
            RestClient.create("http://" + MAILPIT.getHost() + ":" + MAILPIT.getMappedPort(API_PORT) + "/api/v1");

    @BeforeEach
    void emptyTheMailbox() {
        api.delete().uri("/messages").retrieve().toBodilessEntity();
    }

    private static SmtpEmailSender sender(String password, SmtpSecurity security) {
        EmailProperties properties = new EmailProperties(
                "auth@streamvessel.test",
                "Stream Vessel",
                "notifications@streamvessel.test",
                null,
                new Smtp(MAILPIT.getHost(), MAILPIT.getMappedPort(SMTP_PORT), "sv", password, security));
        return (SmtpEmailSender) new EmailConfiguration().smtpEmailSender(properties);
    }

    private JsonNode messages() {
        return api.get().uri("/messages").retrieve().body(JsonNode.class).get("messages");
    }

    @Test
    void deliversTheWholeMessageThroughAnAuthenticatedRelay() {
        sender("secret", SmtpSecurity.NONE)
                .send(
                        "user@streamvessel.test",
                        "Your sign-in code — 123456",
                        "<p>Hello <strong>wörld</strong></p>",
                        "Hello wörld",
                        "owner@streamvessel.test",
                        "notifications@streamvessel.test",
                        List.of(new Attachment(
                                "report.json", "application/json", "{\"a\":1}".getBytes(StandardCharsets.UTF_8))));

        JsonNode inbox = messages();
        assertThat(inbox).hasSize(1);
        String id = inbox.get(0).get("ID").asString();
        JsonNode message = api.get().uri("/message/{id}", id).retrieve().body(JsonNode.class);
        assertThat(message.get("From").get("Address").asString()).isEqualTo("notifications@streamvessel.test");
        assertThat(message.get("From").get("Name").asString()).isEqualTo("Stream Vessel");
        assertThat(message.get("To").get(0).get("Address").asString()).isEqualTo("user@streamvessel.test");
        assertThat(message.get("ReplyTo").get(0).get("Address").asString()).isEqualTo("owner@streamvessel.test");
        assertThat(message.get("Subject").asString()).isEqualTo("Your sign-in code — 123456");
        assertThat(message.get("Text").asString().strip()).isEqualTo("Hello wörld");
        assertThat(message.get("HTML").asString()).contains("<strong>wörld</strong>");
        JsonNode attachment = message.get("Attachments").get(0);
        assertThat(attachment.get("FileName").asString()).isEqualTo("report.json");
        assertThat(attachment.get("ContentType").asString()).isEqualTo("application/json");
    }

    @Test
    void aRejectedPasswordIsADeliveryFailureAndNothingArrives() {
        assertThatThrownBy(() -> sender("wrong", SmtpSecurity.NONE).send("user@streamvessel.test", "s", "<p>b</p>"))
                .isInstanceOf(EmailDeliveryException.class);

        assertThat(messages()).isEmpty();
    }

    @Test
    void startTlsRefusesARelayThatDoesNotOfferIt() {
        assertThatThrownBy(
                        () -> sender("secret", SmtpSecurity.STARTTLS).send("user@streamvessel.test", "s", "<p>b</p>"))
                .isInstanceOf(EmailDeliveryException.class)
                .rootCause()
                .hasMessageContaining("STARTTLS");

        assertThat(messages()).isEmpty();
    }
}
