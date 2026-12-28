package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.email.Attachment;
import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.service.ConnectionReportValidator.ValidatedEnvelope;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.exc.JsonNodeException;

class ConnectionReportMailerTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String ID = "3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13";
    private static final ConnectionReportProperties PROPERTIES = new ConnectionReportProperties(
            "support@streamvessel.test", new ConnectionReportProperties.Report(262144, 16, 5, 200, 20, true));

    private EmailSender emailSender;
    private ConnectionReportMailer mailer;

    @BeforeEach
    void setUp() {
        emailSender = mock(EmailSender.class);
        mailer = new ConnectionReportMailer(emailSender, PROPERTIES);
    }

    private ValidatedEnvelope envelope() {
        return new ValidatedEnvelope(UUID.fromString(ID), ID, 1, "reporter@example.com");
    }

    private String sentHtml() {
        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender).send(eq("support@streamvessel.test"), any(), html.capture(), any());
        return html.getValue();
    }

    @Test
    void summarisesTheLastAttempt() throws Exception {
        String body = """
                {"attempts":[
                  {"error":{"name":"AccessDenied"},"connection":{"endpoint":"first.example.com"}},
                  {"error":{"name":"NoSuchBucket"},"connection":{"endpoint":"s3.example.com"}}],
                 "omittedAttempts":0}""";
        JsonNode root = MAPPER.readTree(body);

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        String html = sentHtml();
        assertThat(html)
                .contains("reporter@example.com")
                .contains(ID)
                .contains("NoSuchBucket")
                .contains("s3.example.com");
        // The last attempt is the subject, not the first.
        assertThat(html).doesNotContain("first.example.com");
    }

    @Test
    void subjectCarriesTheReportId() throws Exception {
        JsonNode root = MAPPER.readTree("{\"attempts\":[]}");

        mailer.send(envelope(), root, "{}".getBytes(StandardCharsets.UTF_8));

        ArgumentCaptor<String> subject = ArgumentCaptor.forClass(String.class);
        verify(emailSender).send(any(), subject.capture(), any(), any());
        assertThat(subject.getValue()).isEqualTo("[connection-report] " + ID);
    }

    @Test
    void rendersPlaceholdersRatherThanThrowingOnAPayloadMissingEverything() throws Exception {
        // The payload shape is allowed to grow; a mailer that throws would lose the report.
        JsonNode root = MAPPER.readTree("{\"attempts\":[{}]}");

        mailer.send(envelope(), root, "{}".getBytes(StandardCharsets.UTF_8));

        assertThat(sentHtml()).contains("—");
    }

    @Test
    void escapesAttackerControlledValues() throws Exception {
        String body = """
                {"attempts":[{"error":{"name":"<script>alert(1)</script>"},
                              "connection":{"endpoint":"<img src=x onerror=1>"}}]}""";
        JsonNode root = MAPPER.readTree(body);

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        String html = sentHtml();
        assertThat(html).doesNotContain("<script>").doesNotContain("<img src=x");
        assertThat(html).contains("&lt;script&gt;");
    }

    @Test
    void surfacesTheReductionMarkers() throws Exception {
        // A report with omittedAttempts: 40 is not the same artifact as one without it, and the
        // summary is what support reads first.
        String body = """
                {"attempts":[{"repeated":3,"lastAt":"2026-08-19T10:00:00Z","degraded":true,
                              "error":{"name":"Timeout"}}],
                 "omittedAttempts":40}""";
        JsonNode root = MAPPER.readTree(body);

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        String html = sentHtml();
        assertThat(html).contains("40");
        assertThat(html).containsIgnoringCase("collapsed");
        assertThat(html).containsIgnoringCase("truncated");
    }

    @Test
    void attachesTheRawBytesNotAReSerialization() throws Exception {
        // A duplicate key is collapsed by the tree parse and cannot be reconstructed from it, so
        // this fixture is the one a re-serialization-of-the-parsed-tree regression cannot fake.
        String body = "{\"a\":1,\"a\":2,\"attempts\":[]}";
        JsonNode root = MAPPER.readTree(body);

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        ArgumentCaptor<List<Attachment>> attachments = ArgumentCaptor.captor();
        verify(emailSender).send(any(), any(), any(), attachments.capture());
        Attachment attached = attachments.getValue().getFirst();
        assertThat(attached.filename()).isEqualTo(ID + ".json");
        assertThat(attached.contentType()).isEqualTo("application/json");
        assertThat(new String(attached.content(), StandardCharsets.UTF_8)).isEqualTo(body);
    }

    @Test
    void alsoAttachesAnIndentedCopyToRead() throws Exception {
        String body = "{\"attempts\":[{\"error\":{\"name\":\"NoSuchBucket\"}}]}";
        JsonNode root = MAPPER.readTree(body);

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<List<Attachment>> attachments = ArgumentCaptor.captor();
        verify(emailSender).send(any(), any(), html.capture(), attachments.capture());
        List<Attachment> sent = attachments.getValue();

        assertThat(sent).hasSize(2);
        assertThat(html.getValue()).contains("plus an indented copy");
        Attachment readable = sent.get(1);
        assertThat(readable.filename()).isEqualTo(ID + "-readable.json");
        assertThat(readable.contentType()).isEqualTo("application/json");

        String indented = new String(readable.content(), StandardCharsets.UTF_8);
        // Readability is the entire point — the client sends one unbroken line.
        assertThat(indented).contains("\n").isNotEqualTo(body);
        // And it must still be the same report, not a mangled one.
        assertThat(MAPPER.readTree(indented)).isEqualTo(root);
    }

    @Test
    void aPayloadThatResistsReSerialisationStillReachesSupport() throws Exception {
        String body = "{\"attempts\":[]}";
        JsonNode root = spy(MAPPER.readTree(body));
        doThrow(JsonNodeException.from(root, "cannot render")).when(root).toPrettyString();

        mailer.send(envelope(), root, body.getBytes(StandardCharsets.UTF_8));

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<List<Attachment>> attachments = ArgumentCaptor.captor();
        verify(emailSender).send(any(), any(), html.capture(), attachments.capture());
        List<Attachment> sent = attachments.getValue();

        // Proves a render was attempted. Without it this test would also pass against an
        // implementation that simply never builds the second attachment.
        verify(root).toPrettyString();

        // The convenience copy is optional; losing the report is not.
        assertThat(sent).hasSize(1);
        assertThat(sent.getFirst().filename()).isEqualTo(ID + ".json");
        assertThat(new String(sent.getFirst().content(), StandardCharsets.UTF_8))
                .isEqualTo(body);
        // And the body must not promise a file that is not attached.
        assertThat(html.getValue()).doesNotContain("plus an indented copy");
    }

    @Test
    void digestNamesTheStoredCount() {
        mailer.sendSuppressionDigest(137);

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender).send(eq("support@streamvessel.test"), any(), html.capture(), any());
        assertThat(html.getValue()).contains("137").contains("connection_reports");
    }

    @Test
    void supportMailIsNotDrawnInTheShell() throws Exception {
        mailer.send(envelope(), MAPPER.readTree("{\"attempts\":[]}"), "{}".getBytes(StandardCharsets.UTF_8));
        mailer.sendSuppressionDigest(137);

        ArgumentCaptor<String> html = ArgumentCaptor.forClass(String.class);
        verify(emailSender, times(2)).send(any(), any(), html.capture(), any());
        assertThat(html.getAllValues()).allSatisfy(body -> assertThat(body).startsWith("<p>"));
    }
}
