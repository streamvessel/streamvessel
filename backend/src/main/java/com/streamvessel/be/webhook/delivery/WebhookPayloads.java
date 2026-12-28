package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.KeyPrefixes;
import com.streamvessel.be.webhook.dto.EventSource;
import com.streamvessel.be.webhook.dto.EventType;
import com.streamvessel.be.webhook.dto.Limits;
import com.streamvessel.be.webhook.dto.WebhookPayload;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * Builds the body of a delivery ({@link WebhookPayload}, the shape webhook-api.md documents) from
 * an event and the download link signed for this attempt.
 *
 * The {@code viewUrl} opens the connection in the web app and never names the file: the web app
 * keeps everything customer-meaningful out of its URLs, since a URL ends up in histories, logs and
 * referrers. The key travels in the signed body instead.
 */
public final class WebhookPayloads {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final String frontEndBaseUrl;

    /** {@code frontEndBaseUrl} is {@code app.front-end.base-url}; a trailing slash is dropped. */
    public WebhookPayloads(String frontEndBaseUrl) {
        this.frontEndBaseUrl = KeyPrefixes.stripTrailingSlash(frontEndBaseUrl.strip());
    }

    /** A presigned download link made for one attempt, and when it stops working. */
    public record DownloadLink(String url, Instant expiresAt) {}

    /** The {@code object.created} payload for {@code event}, carrying {@code link} when there is one. */
    public WebhookPayload objectCreated(ObjectCreatedEvent event, DownloadLink link) {
        String key = event.key();
        if (key.isEmpty() || key.endsWith("/")) {
            // A folder marker: watches never send one, and it would name a file with no name.
            throw new IllegalArgumentException("not a file key");
        }
        int slash = key.lastIndexOf('/');
        return new WebhookPayload(
                EventType.OBJECT_CREATED,
                event.id(),
                event.occurredAt(),
                event.subscriptionId(),
                event.connectionId(),
                event.bucket(),
                key,
                key.substring(slash + 1),
                key.substring(0, slash + 1),
                event.size(),
                event.etag(),
                event.contentType(),
                event.lastModified(),
                event.source(),
                viewUrl(event.connectionId()),
                link == null ? null : link.url(),
                link == null ? null : link.expiresAt());
    }

    /** The {@code automation.test} payload a test sends when no file matches: no file fields. */
    public WebhookPayload automationTest(
            String id, Instant occurredAt, UUID subscriptionId, UUID connectionId, String bucket) {
        return new WebhookPayload(
                EventType.AUTOMATION_TEST,
                id,
                occurredAt,
                subscriptionId,
                connectionId,
                bucket,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                EventSource.TEST,
                viewUrl(connectionId),
                null,
                null);
    }

    /** The bytes to sign and send: compact JSON, fields in the documented order. */
    public static byte[] toJson(WebhookPayload payload) {
        return JSON.writeValueAsBytes(payload);
    }

    /** Null when {@code linkMinutes} is 0 (no link); at most 60 minutes, and a share's cap applies. */
    public static DownloadLink presign(
            StorageGateway gateway, String bucket, String key, int linkMinutes, Instant now) {
        if (linkMinutes <= 0) {
            return null;
        }
        int minutes = gateway.effectivePresignMinutes(Math.min(linkMinutes, Limits.LINK_MINUTES_MAX));
        String url = gateway.presignGet(bucket, key, minutes, null, null);
        return new DownloadLink(url, now.plus(Duration.ofMinutes(minutes)));
    }

    private String viewUrl(UUID connectionId) {
        return frontEndBaseUrl + "/s3-explorer?open=" + connectionId;
    }
}
