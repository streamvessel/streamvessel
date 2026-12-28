package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.webhook.dto.EventSource;
import com.streamvessel.be.webhook.dto.WebhookPayload;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class WebhookPayloadsTest {

    private static final UUID SUBSCRIPTION = UUID.fromString("4b6f3c1e-0d6a-4c39-9f0e-6b0b8a1f2c3d");
    private static final UUID CONNECTION = UUID.fromString("9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d");
    private static final Instant OCCURRED = Instant.parse("2026-11-04T12:00:00Z");
    private static final Instant MODIFIED = Instant.parse("2026-11-04T11:59:58Z");
    private static final Instant EXPIRES = Instant.parse("2026-11-04T13:00:00Z");
    private static final String URL = "https://media.s3.amazonaws.com/inbox/invoice-42.pdf?X-Amz-Signature=abc";
    private static final WebhookPayloads.DownloadLink LINK = new WebhookPayloads.DownloadLink(URL, EXPIRES);

    private final WebhookPayloads payloads = new WebhookPayloads("https://app.streamvessel.com/");

    @Test
    void serializesEveryFieldInTheFixedOrder() {
        WebhookPayload payload = payloads.objectCreated(event("inbox/2026/invoice-42.pdf", "application/pdf"), LINK);

        assertThat(json(payload))
                .isEqualTo("{\"type\":\"object.created\",\"id\":\"evt_1\",\"occurredAt\":\"2026-11-04T12:00:00Z\","
                        + "\"subscriptionId\":\"" + SUBSCRIPTION + "\",\"connectionId\":\"" + CONNECTION + "\","
                        + "\"bucket\":\"media\",\"key\":\"inbox/2026/invoice-42.pdf\",\"name\":\"invoice-42.pdf\","
                        + "\"folder\":\"inbox/2026/\",\"size\":182044,\"etag\":\"\\\"9b2c\\\"\","
                        + "\"contentType\":\"application/pdf\","
                        + "\"lastModified\":\"2026-11-04T11:59:58Z\",\"source\":\"scan\","
                        + "\"viewUrl\":\"https://app.streamvessel.com/s3-explorer?open=" + CONNECTION + "\","
                        + "\"downloadUrl\":\"" + URL + "\",\"downloadUrlExpiresAt\":\"2026-11-04T13:00:00Z\"}");
    }

    @Test
    void theSameEventSerializesToTheSameBytes() {
        ObjectCreatedEvent event = event("inbox/a.txt", "text/plain");

        assertThat(WebhookPayloads.toJson(payloads.objectCreated(event, LINK)))
                .isEqualTo(WebhookPayloads.toJson(payloads.objectCreated(event, LINK)));
    }

    @Test
    void theViewUrlNeverNamesTheFile() {
        WebhookPayload payload = payloads.objectCreated(event("secret-plans/merger.pdf", null), LINK);

        assertThat(payload.viewUrl()).isEqualTo("https://app.streamvessel.com/s3-explorer?open=" + CONNECTION);
        assertThat(payload.viewUrl()).doesNotContain("secret-plans", "merger", "media");
    }

    @Test
    void aFileAtTheBucketRootHasAnEmptyFolder() {
        WebhookPayload payload = payloads.objectCreated(event("report.csv", "text/csv"), LINK);

        assertThat(payload.name()).isEqualTo("report.csv");
        assertThat(payload.folder()).isEmpty();
    }

    @Test
    void withoutALinkLeavesOutTheLinkAndWhatTheListingDidNotSay() {
        ObjectCreatedEvent event = new ObjectCreatedEvent(
                "evt_1", OCCURRED, SUBSCRIPTION, CONNECTION, "media", "a/b.bin", 3, null, null, null, EventSource.SCAN);

        String json = json(payloads.objectCreated(event, null));

        assertThat(json).doesNotContain("downloadUrl", "etag", "contentType", "lastModified");
        assertThat(json).contains("\"size\":3", "\"viewUrl\":");
    }

    @Test
    void refusesAFolderMarker() {
        assertThatThrownBy(() -> payloads.objectCreated(event("reports/2026/", null), LINK))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aTestWithNoFileCarriesNoFileFields() {
        String json = json(payloads.automationTest("evt_2", OCCURRED, SUBSCRIPTION, CONNECTION, "media"));

        assertThat(json)
                .isEqualTo("{\"type\":\"automation.test\",\"id\":\"evt_2\",\"occurredAt\":\"2026-11-04T12:00:00Z\","
                        + "\"subscriptionId\":\"" + SUBSCRIPTION + "\",\"connectionId\":\"" + CONNECTION + "\","
                        + "\"bucket\":\"media\",\"source\":\"test\","
                        + "\"viewUrl\":\"https://app.streamvessel.com/s3-explorer?open=" + CONNECTION + "\"}");
    }

    @Test
    void keepsNonAsciiKeysIntact() {
        WebhookPayload payload = payloads.objectCreated(event("Rechnungen/März ü.pdf", "application/pdf"), LINK);

        assertThat(json(payload)).contains("\"name\":\"März ü.pdf\"", "\"folder\":\"Rechnungen/\"");
    }

    private static ObjectCreatedEvent event(String key, String contentType) {
        return new ObjectCreatedEvent(
                "evt_1",
                OCCURRED,
                SUBSCRIPTION,
                CONNECTION,
                "media",
                key,
                182044,
                "\"9b2c\"",
                contentType,
                MODIFIED,
                EventSource.SCAN);
    }

    private static String json(WebhookPayload payload) {
        return new String(WebhookPayloads.toJson(payload), StandardCharsets.UTF_8);
    }
}
