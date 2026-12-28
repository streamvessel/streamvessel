package com.streamvessel.be.email;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class ResendEmailSenderTest {

    private MockRestServiceServer server;
    private ResendEmailSender sender;

    @BeforeEach
    void setUp() {
        sender = senderOver(new EmailProperties(
                "auth@streamvessel.test",
                "Stream Vessel",
                "notifications@streamvessel.test",
                new EmailProperties.Resend("test-key"),
                null));
    }

    /** Bind to the Builder, not a built RestClient: RestClient.create(restTemplate) copies the
     *  request factory at construction, so binding afterwards intercepts nothing. */
    private ResendEmailSender senderOver(EmailProperties properties) {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        return new ResendEmailSender(builder, properties);
    }

    @Test
    void postsToResendWithBearerAuthAndANamedSender() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(method(org.springframework.http.HttpMethod.POST))
                .andExpect(header(HttpHeaders.AUTHORIZATION, "Bearer test-key"))
                .andExpect(jsonPath("$.from").value("Stream Vessel <auth@streamvessel.test>"))
                .andExpect(jsonPath("$.to[0]").value("user@example.com"))
                .andExpect(jsonPath("$.subject").value("Your sign-in code"))
                .andExpect(jsonPath("$.html").value("<p>123456</p>"))
                .andExpect(jsonPath("$.reply_to").doesNotExist())
                .andRespond(withSuccess("{\"id\":\"abc\"}", MediaType.APPLICATION_JSON));

        sender.send("user@example.com", "Your sign-in code", "<p>123456</p>");

        server.verify();
    }

    @Test
    void fallsBackToABareAddressWhenNoDisplayNameIsConfigured() {
        ResendEmailSender bare = senderOver(new EmailProperties(
                "auth@streamvessel.test",
                null,
                "notifications@streamvessel.test",
                new EmailProperties.Resend("test-key"),
                null));
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.from").value("auth@streamvessel.test"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        bare.send("user@example.com", "subject", "<p>body</p>");

        server.verify();
    }

    @Test
    void derivesTheTextPartFromTheHtmlBeingSent() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.html").value("<p>Hello <strong>world</strong></p>"))
                .andExpect(jsonPath("$.text").value("Hello world"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        sender.send("user@example.com", "subject", "<p>Hello <strong>world</strong></p>");

        server.verify();
    }

    @Test
    void setsReplyToWhenSendWithReplyToIsUsed() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.reply_to").value("owner@example.com"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        sender.sendWithReplyTo("user@example.com", "subject", "<p>body</p>", "owner@example.com", null);

        server.verify();
    }

    @Test
    void sendWithReplyToDefaultsToTheConfiguredFromAddressWhenNoOverrideIsGiven() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.from").value("Stream Vessel <auth@streamvessel.test>"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        sender.sendWithReplyTo("user@example.com", "subject", "<p>body</p>", "owner@example.com", null);

        server.verify();
    }

    @Test
    void sendWithReplyToUsesTheGivenFromAddressAndStillAppliesTheDisplayName() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.from").value("Stream Vessel <notifications@streamvessel.test>"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        sender.sendWithReplyTo(
                "user@example.com", "subject", "<p>body</p>", "owner@example.com", "notifications@streamvessel.test");

        server.verify();
    }

    @Test
    void wrapsProviderFailureInEmailDeliveryException() {
        server.expect(requestTo("https://api.resend.com/emails")).andRespond(withServerError());

        assertThatThrownBy(() -> sender.send("user@example.com", "s", "<p>b</p>"))
                .isInstanceOf(EmailDeliveryException.class);

        server.verify();
    }

    @Test
    void sendsAttachmentAsBase64WithSnakeCaseContentType() {
        server.expect(requestTo("https://api.resend.com/emails"))
                // Resend's REST body is snake_case; the sender builds a literal Map, so a
                // camelCase key would be sent verbatim and silently ignored by the provider.
                .andExpect(jsonPath("$.attachments[0].filename").value("report.json"))
                .andExpect(jsonPath("$.attachments[0].content_type").value("application/json"))
                .andExpect(jsonPath("$.attachments[0].content").value("eyJhIjoxfQ=="))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        sender.send(
                "support@streamvessel.test",
                "subject",
                "<p>body</p>",
                List.of(new Attachment(
                        "report.json", "application/json", "{\"a\":1}".getBytes(StandardCharsets.UTF_8))));

        server.verify();
    }

    @Test
    void omitsTheAttachmentsKeyWhenThereAreNone() {
        server.expect(requestTo("https://api.resend.com/emails"))
                .andExpect(jsonPath("$.attachments").doesNotExist())
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        // The 3-arg default must keep behaving exactly as it did for LoginCodeMailer.
        sender.send("user@streamvessel.test", "subject", "<p>body</p>");

        server.verify();
    }
}
