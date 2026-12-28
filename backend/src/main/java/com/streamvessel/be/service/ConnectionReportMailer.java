package com.streamvessel.be.service;

import static com.streamvessel.be.util.JsonNodes.text;

import com.streamvessel.be.email.Attachment;
import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.MailText;
import com.streamvessel.be.service.ConnectionReportValidator.ValidatedEnvelope;
import java.nio.charset.StandardCharsets;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;

/**
 * The support notification.
 *
 * <p>Every interpolated value is HTML-escaped: the body goes into Resend's {@code html} field and
 * error names, endpoints and the reporter's address are all attacker-controlled. The summary
 * interpolates into element content only — adding any attribute or URL interpolation would need
 * URL-context encoding instead and invalidates that argument.
 */
@Component
@Slf4j
@RequiredArgsConstructor
public class ConnectionReportMailer {

    private final EmailSender emailSender;
    private final ConnectionReportProperties properties;

    public void send(ValidatedEnvelope envelope, JsonNode root, byte[] rawBody) {
        JsonNode attempts = root.path("attempts");
        JsonNode last = attempts.isArray() && !attempts.isEmpty() ? attempts.get(attempts.size() - 1) : null;

        // Resolved before the body is written: the readable copy is best-effort, so the body has
        // to describe what is actually attached rather than what was intended.
        List<Attachment> attachments = attachments(envelope.rawReportId(), root, rawBody);

        String html = """
                <p>Connection report <strong>%s</strong></p>
                <ul>
                  <li>Reporter: %s</li>
                  <li>Attempts: %d</li>
                  <li>Last error: %s</li>
                  <li>Endpoint: %s</li>
                </ul>
                %s
                <p>%s</p>
                """.formatted(
                escape(envelope.rawReportId()),
                escape(envelope.contactEmail()),
                attempts.isArray() ? attempts.size() : 0,
                escape(text(last == null ? null : last.path("error").path("name"))),
                escape(text(last == null ? null : last.path("connection").path("endpoint"))),
                reductionMarkers(root, last),
                attachmentNote(attachments));

        emailSender.send(properties.inbox(), "[connection-report] " + envelope.rawReportId(), html, attachments);
    }

    private static String attachmentNote(List<Attachment> attachments) {
        return attachments.size() > 1
                ? "Attached: the payload exactly as sent, plus an indented copy to read."
                : "Attached: the payload exactly as sent — the indented copy could not be rendered.";
    }

    /**
     * Two files, not one. The first is the bytes as they arrived: re-serializing drops duplicate
     * keys and rewrites number literals, and when a provider's odd error shape is the subject of
     * the ticket that is the detail worth having. The second is the same content indented, because
     * the client sends one unbroken line and nobody reads that.
     */
    private List<Attachment> attachments(String reportId, JsonNode root, byte[] rawBody) {
        Attachment asSent = new Attachment(reportId + ".json", "application/json", rawBody);
        try {
            byte[] indented = root.toPrettyString().getBytes(StandardCharsets.UTF_8);
            return List.of(asSent, new Attachment(reportId + "-readable.json", "application/json", indented));
        } catch (JacksonException e) {
            // Narrow to Jackson, matching SupportController and RedirectStateCodec: rendering is
            // the only thing here that can fail on a strange payload, and a wider catch would
            // swallow a later bug introduced inside the try. Best-effort, like the summary above —
            // a payload that resists re-serialization must still reach support, just without the
            // convenience copy.
            log.warn("Could not render a readable copy of connection report {}", reportId, e);
            return List.of(asSent);
        }
    }

    /** One message per window, so support learns the budget is suppressing real reports. */
    public void sendSuppressionDigest(long storedThisWindow) {
        String html = """
                <p>The connection-report mail budget is exhausted for this window.</p>
                <p>%d reports have been accepted in the last hour; further ones are being stored
                without a notification. Query <code>connection_reports</code> to work through them.</p>
                """.formatted(storedThisWindow);

        emailSender.send(properties.inbox(), "[connection-report] mail budget exceeded", html, List.of());
    }

    /**
     * repeated / lastAt / degraded / omittedAttempts all mean "this payload was reduced". A reduced
     * history read as a complete one is a wrong diagnosis, so the summary says so.
     */
    private String reductionMarkers(JsonNode root, JsonNode last) {
        StringBuilder markers = new StringBuilder();
        int omitted = root.path("omittedAttempts").asInt(0);
        if (omitted > 0) {
            markers.append("<li>Attempts omitted entirely: ").append(omitted).append("</li>");
        }
        if (last != null) {
            int repeated = last.path("repeated").asInt(0);
            if (repeated > 0) {
                markers.append("<li>Identical failures collapsed: ")
                        .append(repeated)
                        .append(" (last at ")
                        .append(escape(text(last.path("lastAt"))))
                        .append(")</li>");
            }
            if (last.path("degraded").asBoolean(false)) {
                markers.append("<li>Last attempt truncated: message and responseBody were shortened"
                        + " and fields dropped</li>");
            }
        }
        return markers.isEmpty() ? "" : "<p><strong>This payload was reduced:</strong></p><ul>" + markers + "</ul>";
    }

    private static String escape(String value) {
        return MailText.escapeOrDash(value);
    }
}
