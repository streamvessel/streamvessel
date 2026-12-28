package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.security.outbound.GuardedHttpsPost.Answer;
import com.streamvessel.be.webhook.WebhookSubscription;
import com.streamvessel.be.webhook.delivery.WebhookSender.SendResult;
import com.streamvessel.be.webhook.delivery.WebhookSender.Target;
import com.streamvessel.be.webhook.delivery.WebhookTransport.Purpose;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class WebhookSenderTest {

    private static final Instant NOW = Instant.parse("2026-11-08T12:00:00Z");
    private static final String SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    private static final String OLD_SECRET = "whsec_" + Base64.getEncoder().encodeToString(new byte[32]);
    private static final String URL = "https://hooks.example.test/in";
    private static final byte[] BODY = "{\"type\":\"object.created\"}".getBytes(StandardCharsets.UTF_8);

    private record Sent(Purpose purpose, URI uri, Map<String, String> headers, byte[] body) {}

    /** How the stand-in target answers what was sent. */
    @FunctionalInterface
    private interface Reply {
        Answer to(Sent sent) throws GuardedHttps.Refused;
    }

    private Sent sent;
    private Reply reply = sent -> new Answer(204, new byte[0]);

    private final EncryptorService encryptor = mock(EncryptorService.class);
    private final WebhookSender sender = new WebhookSender(
            (purpose, uri, headers, body) -> {
                sent = new Sent(purpose, uri, headers, body);
                return reply.to(sent);
            },
            encryptor,
            Clock.fixed(NOW, ZoneOffset.UTC));

    private SendResult send(Target target) {
        return sender.send(target, "evt_1", BODY, Purpose.DELIVERY);
    }

    private SendResult send() {
        return send(new Target(URL, List.of(SECRET), null, null));
    }

    private void answer(int status, String body) {
        reply = sent -> new Answer(status, body.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void sendsTheSignedBodyAsJson() {
        SendResult result = send();

        assertThat(result.delivered()).isTrue();
        assertThat(result.statusCode()).isEqualTo(204);
        assertThat(sent.purpose()).isEqualTo(Purpose.DELIVERY);
        assertThat(sent.uri()).hasToString(URL);
        assertThat(sent.body()).isEqualTo(BODY);
        assertThat(sent.headers())
                .containsAllEntriesOf(WebhookSigner.headers("evt_1", NOW, BODY, List.of(SECRET)))
                .containsEntry("Content-Type", "application/json")
                .containsEntry("User-Agent", WebhookSender.USER_AGENT);
    }

    @Test
    void anUnsignedReceiverGetsItsHeaderAndNoSignature() {
        sender.send(new Target(URL, List.of(), "X-Api-Key", "k-123"), "evt_1", BODY, Purpose.TEST);

        assertThat(sent.purpose()).isEqualTo(Purpose.TEST);
        assertThat(sent.headers()).containsEntry("X-Api-Key", "k-123").doesNotContainKey("webhook-signature");
    }

    @Test
    void anExtraHeaderNamedLikeOursReplacesIt() {
        send(new Target(URL, List.of(), "content-type", "text/plain"));

        assertThat(sent.headers()).containsEntry("Content-Type", "text/plain").hasSize(2);
    }

    @Test
    void aFailureKeepsTheStatusAndTheStartOfTheAnswer() {
        answer(503, "upstream\r\n  down");

        SendResult result = send();

        assertThat(result.delivered()).isFalse();
        assertThat(result.gone()).isFalse();
        assertThat(result.statusCode()).isEqualTo(503);
        assertThat(result.reason()).isEqualTo("Service Unavailable: upstream down");
    }

    @Test
    void aLongAnswerIsCut() {
        answer(500, "x".repeat(2048));

        assertThat(send().reason()).hasSize("Internal Server Error: ".length() + WebhookSender.ANSWER_EXCERPT + 1);
    }

    @Test
    void goneIsTold() {
        answer(410, "");

        SendResult result = send();

        assertThat(result.gone()).isTrue();
        assertThat(result.reason()).isEqualTo("Gone");
    }

    @Test
    void anEchoedHeaderValueOrSignatureNeverReachesTheLog() {
        reply = echo -> new Answer(400, echo.headers().toString().getBytes(StandardCharsets.UTF_8));

        SendResult result = send(new Target(URL, List.of(SECRET, OLD_SECRET), "X-Api-Key", "k-123-secret"));

        assertThat(result.reason())
                .startsWith("Bad Request: ")
                .contains("[redacted]")
                .doesNotContain("k-123-secret");
        for (String signature : sent.headers().get("webhook-signature").split(" ")) {
            assertThat(result.reason()).doesNotContain(signature.substring("v1,".length()));
        }
    }

    @Test
    void aSecretEchoedAcrossTheCutIsStillRedacted() {
        String headerValue = "k-".repeat(20);
        answer(400, "x".repeat(WebhookSender.ANSWER_EXCERPT - 10) + headerValue);

        SendResult result = send(new Target(URL, List.of(), "X-Api-Key", headerValue));

        assertThat(result.reason()).doesNotContain("k-k-");
    }

    @ParameterizedTest
    @ValueSource(strings = {"sk_live\tabc", "sk_live  abc", "sk_live abc "})
    void aHeaderValueWithOddWhitespaceIsRedactedFromItsTrimmedEcho(String headerValue) {
        // A server trims and folds header whitespace before echoing it back.
        answer(400, "you sent sk_live abc, which is wrong");

        SendResult result = send(new Target(URL, List.of(), "X-Api-Key", headerValue));

        assertThat(result.reason()).isEqualTo("Bad Request: you sent [redacted], which is wrong");
    }

    @Test
    void aRefusalIsAnAnswerWithNoStatus() {
        reply = refused -> {
            throw new GuardedHttps.Refused("host resolves to a non-public address");
        };

        SendResult result = send();

        assertThat(result.statusCode()).isNull();
        assertThat(result.busy()).isFalse();
        assertThat(result.reason()).isEqualTo("host resolves to a non-public address");
    }

    @Test
    void aBusyGuardIsNotTheReceiversFault() {
        reply = busy -> {
            throw new GuardedHttps.Busy("every slot is taken");
        };

        assertThat(send().busy()).isTrue();
    }

    @Test
    void aMalformedAddressIsNotSent() {
        SendResult result = send(new Target("https://exa mple.test/in", List.of(), null, null));

        assertThat(sent).isNull();
        assertThat(result.statusCode()).isNull();
        assertThat(result.busy()).isFalse();
        assertThat(result.reason()).isEqualTo("not a valid address");
    }

    /** Signing sits outside the send's own error handling, so a bad secret is never blamed on the target. */
    @Test
    void aSecretThatCannotSignThrowsBeforeAnythingIsSent() {
        assertThatThrownBy(() -> send(new Target(URL, List.of("not-a-whsec-secret"), null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(sent).isNull();
    }

    @Test
    void aSavedAutomationSignsWithItsPreviousSecretOnlyDuringTheOverlap() {
        when(encryptor.decrypt(eq("enc-current"), anyString())).thenReturn(SECRET);
        when(encryptor.decrypt(eq("enc-previous"), anyString())).thenReturn(OLD_SECRET);
        when(encryptor.decrypt(eq("enc-header"), anyString())).thenReturn("k-123");
        WebhookSubscription automation = new WebhookSubscription();
        automation.setTargetUrl(URL);
        automation.setSalt("salt");
        automation.setSignatureEnabled(true);
        automation.setSecretEncrypted("enc-current");
        automation.setPreviousSecretEncrypted("enc-previous");
        automation.setPreviousSecretUntil(NOW.plus(Duration.ofHours(1)));
        automation.setHeaderName("X-Api-Key");
        automation.setHeaderValueEncrypted("enc-header");

        assertThat(sender.targetOf(automation, NOW))
                .isEqualTo(new Target(URL, List.of(SECRET, OLD_SECRET), "X-Api-Key", "k-123"));
        assertThat(sender.targetOf(automation, NOW.plus(Duration.ofHours(2))).secrets())
                .containsExactly(SECRET);

        automation.setSignatureEnabled(false);
        assertThat(sender.targetOf(automation, NOW).secrets()).isEmpty();
    }
}
