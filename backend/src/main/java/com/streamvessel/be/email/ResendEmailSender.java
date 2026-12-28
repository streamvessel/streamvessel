package com.streamvessel.be.email;

import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

public class ResendEmailSender implements EmailSender {

    /** Not configurable: one value, never overridden by any profile or environment. */
    private static final String BASE_URL = "https://api.resend.com";

    private final RestClient restClient;
    private final EmailProperties properties;

    public ResendEmailSender(RestClient.Builder builder, EmailProperties properties) {
        this.properties = properties;
        this.restClient = builder.baseUrl(BASE_URL).build();
    }

    @Override
    public void send(
            String to,
            String subject,
            String htmlBody,
            String textBody,
            String replyTo,
            String from,
            List<Attachment> attachments) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("from", fromHeader(from));
        body.put("to", List.of(to));
        body.put("subject", subject);
        body.put("html", htmlBody);
        body.put("text", textBody);
        if (replyTo != null && !replyTo.isBlank()) {
            body.put("reply_to", replyTo);
        }
        if (!attachments.isEmpty()) {
            // snake_case content_type: this is a literal Map, so no naming strategy applies.
            body.put(
                    "attachments",
                    attachments.stream()
                            .map(a -> Map.of(
                                    "filename", a.filename(),
                                    "content_type", a.contentType(),
                                    "content", Base64.getEncoder().encodeToString(a.content())))
                            .toList());
        }
        try {
            restClient
                    .post()
                    .uri("/emails")
                    .header("Authorization", "Bearer " + properties.resend().apiKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body)
                    .retrieve()
                    .toBodilessEntity();
        } catch (RestClientException e) {
            throw new EmailDeliveryException("Resend rejected the message", e);
        }
    }

    /** "Display Name <address>" — the format Resend, like most providers, expects for a named
     *  sender. {@code from} overrides the configured default address; the display name applies
     *  either way. Falls back to a bare address if no display name is configured. */
    private String fromHeader(String from) {
        String address = properties.senderAddress(from);
        String name = properties.senderName();
        return name == null ? address : name + " <" + address + ">";
    }
}
