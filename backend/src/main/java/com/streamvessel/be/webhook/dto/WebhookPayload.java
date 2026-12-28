package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonPropertyOrder;
import java.time.Instant;
import java.util.UUID;

/**
 * The body POSTed to the target, signed per Standard Webhooks ({@code webhook-id} is {@code id}).
 * Metadata and links only: no content, user email, connection name or endpoint. Absent fields are
 * omitted, not sent as null: the file fields on an {@code automation.test} with no file, and both
 * download fields when the link is off. The order is fixed, as webhook-api.md shows it, rather than
 * left to the mapper: these bytes are what is signed.
 *
 * @param id                   the event id, stable across retries; targets dedupe on it
 * @param subscriptionId       the automation's id
 * @param name                 the key's last segment
 * @param folder               the key up to and including its last {@code /}; empty at the root
 * @param viewUrl              opens the file in the web app
 * @param downloadUrl          presigned fresh for each attempt
 * @param downloadUrlExpiresAt when {@code downloadUrl} stops working, at most 60 minutes after send
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonPropertyOrder({
    "type",
    "id",
    "occurredAt",
    "subscriptionId",
    "connectionId",
    "bucket",
    "key",
    "name",
    "folder",
    "size",
    "etag",
    "contentType",
    "lastModified",
    "source",
    "viewUrl",
    "downloadUrl",
    "downloadUrlExpiresAt"
})
public record WebhookPayload(
        EventType type,
        String id,
        Instant occurredAt,
        UUID subscriptionId,
        UUID connectionId,
        String bucket,
        String key,
        String name,
        String folder,
        Long size,
        String etag,
        String contentType,
        Instant lastModified,
        EventSource source,
        String viewUrl,
        String downloadUrl,
        Instant downloadUrlExpiresAt) {}
