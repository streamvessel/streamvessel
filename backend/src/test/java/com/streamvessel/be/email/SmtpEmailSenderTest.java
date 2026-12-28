package com.streamvessel.be.email;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.email.EmailProperties.Smtp;
import com.streamvessel.be.email.EmailProperties.SmtpSecurity;
import jakarta.mail.Session;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Properties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.context.annotation.UserConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;

class SmtpEmailSenderTest {

    private final ApplicationContextRunner context =
            new ApplicationContextRunner().withConfiguration(UserConfigurations.of(EmailConfiguration.class));

    private JavaMailSender mailSender;

    @BeforeEach
    void setUp() {
        mailSender = mock(JavaMailSender.class);
        when(mailSender.createMimeMessage()).thenReturn(new MimeMessage(Session.getInstance(new Properties())));
    }

    private static EmailProperties properties(String fromName) {
        return new EmailProperties("auth@streamvessel.test", fromName, "notifications@streamvessel.test", null, null);
    }

    private MimeMessage sent() {
        ArgumentCaptor<MimeMessage> captor = ArgumentCaptor.forClass(MimeMessage.class);
        verify(mailSender).send(captor.capture());
        return captor.getValue();
    }

    @Test
    void sendsAsTheConfiguredAddressUnderTheDisplayName() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .send("user@streamvessel.test", "Your sign-in code", "<p>123456</p>");

        MimeMessage message = sent();
        InternetAddress from = (InternetAddress) message.getFrom()[0];
        assertThat(from.getAddress()).isEqualTo("auth@streamvessel.test");
        assertThat(from.getPersonal()).isEqualTo("Stream Vessel");
        assertThat(message.getAllRecipients()).extracting(Object::toString).containsExactly("user@streamvessel.test");
        assertThat(message.getSubject()).isEqualTo("Your sign-in code");
        assertThat(message.getHeader("Reply-To")).isNull();
    }

    @Test
    void fallsBackToABareAddressWhenNoDisplayNameIsConfigured() throws Exception {
        new SmtpEmailSender(mailSender, properties(" ")).send("user@streamvessel.test", "s", "<p>b</p>");

        InternetAddress from = (InternetAddress) sent().getFrom()[0];
        assertThat(from.getAddress()).isEqualTo("auth@streamvessel.test");
        assertThat(from.getPersonal()).isNull();
    }

    @Test
    void usesTheGivenFromAddressAndReplyTo() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .sendWithReplyTo(
                        "user@streamvessel.test",
                        "s",
                        "<p>b</p>",
                        "owner@streamvessel.test",
                        "notifications@streamvessel.test");

        MimeMessage message = sent();
        InternetAddress from = (InternetAddress) message.getFrom()[0];
        assertThat(from.getAddress()).isEqualTo("notifications@streamvessel.test");
        assertThat(from.getPersonal()).isEqualTo("Stream Vessel");
        assertThat(message.getReplyTo()).extracting(Object::toString).containsExactly("owner@streamvessel.test");
    }

    @Test
    void carriesTheTextPartTheHtmlPartAndEveryAttachment() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .send(
                        "support@streamvessel.test",
                        "s",
                        "<p>Hello <strong>world</strong></p>",
                        List.of(new Attachment(
                                "report.json", "application/json", "{\"a\":1}".getBytes(StandardCharsets.UTF_8))));

        MimeMessage message = sent();
        message.saveChanges();
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        message.writeTo(raw);
        assertThat(raw.toString(StandardCharsets.UTF_8))
                .contains("text/plain", "Hello world", "text/html", "<strong>world</strong>")
                .contains("application/json", "filename=report.json");
    }

    @Test
    void sendsAnInternationalDomainInItsAsciiForm() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .sendWithReplyTo("user@bücher.test", "s", "<p>b</p>", "owner@bücher.test", null);

        MimeMessage message = sent();
        assertThat(message.getAllRecipients()).extracting(Object::toString).containsExactly("user@xn--bcher-kva.test");
        assertThat(SmtpEmailSender.asciiAddress("User@BÜCHER.test")).isEqualTo("User@xn--bcher-kva.test");
        assertThat(SmtpEmailSender.asciiAddress("user@bu\u0308cher.test")).isEqualTo("user@xn--bcher-kva.test");
        assertThat(SmtpEmailSender.asciiAddress("user@bücher.TEST")).isEqualTo("user@xn--bcher-kva.TEST");
        assertThat(SmtpEmailSender.asciiAddress("user@StreamVessel.TEST")).isEqualTo("user@StreamVessel.TEST");
        // A browser's email field often submits an international domain already in punycode.
        assertThat(SmtpEmailSender.asciiAddress("user@xn--bcher-kva.test")).isEqualTo("user@xn--bcher-kva.test");
        assertThat(message.getReplyTo()).extracting(Object::toString).containsExactly("owner@xn--bcher-kva.test");
        assertThat(((InternetAddress) message.getFrom()[0]).getAddress()).isEqualTo("auth@streamvessel.test");
    }

    @Test
    void sendsAsAnInternationalDomainInItsAsciiForm() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .sendWithReplyTo("user@streamvessel.test", "s", "<p>b</p>", null, "auth@bücher.test");

        InternetAddress from = (InternetAddress) sent().getFrom()[0];
        assertThat(from.getAddress()).isEqualTo("auth@xn--bcher-kva.test");
        assertThat(from.getPersonal()).isEqualTo("Stream Vessel");
    }

    @Test
    void refusesANonAsciiMailboxNameRatherThanSendingItElsewhere() {
        assertThatThrownBy(() -> new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                        .send("šarah@streamvessel.test", "s", "<p>b</p>"))
                .isInstanceOf(EmailDeliveryException.class)
                .hasMessageContaining("non-ASCII");
        verify(mailSender, never()).send(any(MimeMessage.class));
    }

    @Test
    void refusesADomainTheConversionWouldTurnIntoAnotherOne() {
        // ß becomes ss, final sigma becomes sigma, and a zero-width joiner disappears...
        // ...and a letter newer than the JDK's tables keeps its upper case, a different domain.
        for (String domain :
                List.of("straße.test", "ςstreamvessel.test", "a\u200Db.test", "\u2C00.test", "bücher\u3002test")) {
            assertThatThrownBy(() -> SmtpEmailSender.asciiAddress("user@" + domain))
                    .as(domain)
                    .isInstanceOf(EmailDeliveryException.class);
        }
        verify(mailSender, never()).send(any(MimeMessage.class));
    }

    @Test
    void leavesOffAReplyToSmtpCannotCarryAndStillSends() throws Exception {
        new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                .sendWithReplyTo("user@streamvessel.test", "s", "<p>b</p>", "josé@streamvessel.test", null);

        assertThat(sent().getHeader("Reply-To")).isNull();
    }

    @Test
    void wrapsARelayFailureInEmailDeliveryException() {
        doThrow(new MailSendException("relay said no")).when(mailSender).send(any(MimeMessage.class));

        assertThatThrownBy(() -> new SmtpEmailSender(mailSender, properties("Stream Vessel"))
                        .send("user@streamvessel.test", "s", "<p>b</p>"))
                .isInstanceOf(EmailDeliveryException.class)
                .hasCauseInstanceOf(MailSendException.class);
    }

    @Test
    void startTlsIsTheDefaultAndIsRequiredNotMerelyOffered() {
        JavaMailSenderImpl transport =
                SmtpEmailSender.transport(new Smtp("smtp.streamvessel.test", null, "sv", "secret", null));

        assertThat(transport.getPort()).isEqualTo(587);
        assertThat(transport.getJavaMailProperties())
                .containsEntry("mail.smtp.starttls.enable", "true")
                .containsEntry("mail.smtp.starttls.required", "true")
                .containsEntry("mail.smtp.ssl.checkserveridentity", "true")
                .containsEntry("mail.smtp.auth", "true")
                .doesNotContainKey("mail.smtp.ssl.enable");
        assertThat(transport.getUsername()).isEqualTo("sv");
        assertThat(transport.getPassword()).isEqualTo("secret");
    }

    @Test
    void sslSpeaksTlsFromTheFirstByteOnItsOwnPort() {
        JavaMailSenderImpl transport =
                SmtpEmailSender.transport(new Smtp("smtp.streamvessel.test", null, "sv", "secret", SmtpSecurity.SSL));

        assertThat(transport.getPort()).isEqualTo(465);
        assertThat(transport.getJavaMailProperties())
                .containsEntry("mail.smtp.ssl.enable", "true")
                .containsEntry("mail.smtp.ssl.checkserveridentity", "true")
                .doesNotContainKey("mail.smtp.starttls.enable");
    }

    @Test
    void noneSendsWithoutTlsAndABlankUsernameSendsWithoutSigningIn() {
        JavaMailSenderImpl transport =
                SmtpEmailSender.transport(new Smtp(" localhost ", 2525, " ", "ignored", SmtpSecurity.NONE));

        assertThat(transport.getHost()).isEqualTo("localhost");
        assertThat(transport.getPort()).isEqualTo(2525);
        assertThat(transport.getUsername()).isNull();
        assertThat(transport.getPassword()).isNull();
        assertThat(transport.getJavaMailProperties())
                .containsEntry("mail.smtp.auth", "false")
                .doesNotContainKeys("mail.smtp.starttls.enable", "mail.smtp.ssl.enable");
    }

    @Test
    void everyConnectionHasTimeouts() {
        JavaMailSenderImpl transport =
                SmtpEmailSender.transport(new Smtp("smtp.streamvessel.test", null, null, null, null));

        assertThat(transport.getJavaMailProperties())
                .containsEntry("mail.smtp.connectiontimeout", "5000")
                .containsEntry("mail.smtp.timeout", "10000")
                .containsEntry("mail.smtp.writetimeout", "10000");
    }

    @Test
    void refusesToStartWithoutAHost() {
        assertThatThrownBy(() -> SmtpEmailSender.transport(null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("app.email.smtp.host");
        assertThatThrownBy(() -> SmtpEmailSender.transport(new Smtp(" ", 25, null, null, SmtpSecurity.NONE)))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void theSmtpProviderBindsItsSettingsFromAppEmailSmtp() {
        context.withPropertyValues(
                        "app.email.provider=smtp",
                        "app.email.from=auth@streamvessel.test",
                        "app.email.smtp.host=smtp.streamvessel.test",
                        "app.email.smtp.port=",
                        "app.email.smtp.security=ssl")
                .run(started -> {
                    assertThat(started).hasSingleBean(EmailSender.class);
                    assertThat(started.getBean(EmailSender.class)).isInstanceOf(SmtpEmailSender.class);
                    EmailProperties.Smtp smtp =
                            started.getBean(EmailProperties.class).smtp();
                    assertThat(smtp.security()).isEqualTo(SmtpSecurity.SSL);
                    assertThat(smtp.port()).isNull();
                });
    }

    @Test
    void theSmtpProviderWithNoHostFailsStartup() {
        context.withPropertyValues("app.email.provider=smtp", "app.email.smtp.host=")
                .run(started -> assertThat(started)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("app.email.smtp.host"));
    }
}
