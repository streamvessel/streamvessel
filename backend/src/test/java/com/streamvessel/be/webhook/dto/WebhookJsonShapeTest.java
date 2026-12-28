package com.streamvessel.be.webhook.dto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The wire names the web app and the n8n node build against; a rename here breaks both. */
class WebhookJsonShapeTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID ID = UUID.fromString("0b6f1d2e-3c4a-4b5c-8d6e-7f8091a2b3c4");
    private static final UUID CONNECTION = UUID.fromString("5e1c9a40-2b7d-4f3e-9a10-1c2d3e4f5a6b");
    private static final Instant AT = Instant.parse("2026-11-04T12:00:00Z");

    private static JsonNode tree(Object value) {
        return JSON.readTree(JSON.writeValueAsString(value));
    }

    static AutomationResponse managedAutomation() {
        return new AutomationResponse(
                ID,
                "Invoice OCR",
                CONNECTION,
                "Backups (S3)",
                "media",
                "inbox/",
                true,
                "*.pdf",
                CheckInterval.FIVE_MINUTES,
                "https://acme.app.n8n.cloud/webhook/abc",
                "acme.app.n8n.cloud",
                60,
                true,
                null,
                AutomationKind.MANAGED,
                new ManagedRefDto("wf-42", "Invoice OCR", "https://acme.app.n8n.cloud/workflow/wf-42"),
                AutomationStatus.PENDING_APPROVAL,
                null,
                null,
                null,
                null,
                null,
                0,
                null,
                AT,
                new ActorDto(ActorType.OAUTH, UUID.randomUUID(), "n8n"));
    }

    @Test
    void anAutomationCarriesEveryFieldTheUiShowsAndNeverASecret() {
        JsonNode json = tree(managedAutomation());

        assertThat(json.propertyNames())
                .containsExactlyInAnyOrder(
                        "id",
                        "name",
                        "connectionId",
                        "connectionName",
                        "bucket",
                        "prefix",
                        "recursive",
                        "glob",
                        "interval",
                        "targetUrl",
                        "targetHost",
                        "linkMinutes",
                        "signatureEnabled",
                        "headerName",
                        "kind",
                        "managedRef",
                        "status",
                        "lastCheckedAt",
                        "nextCheckAt",
                        "lastSentAt",
                        "failingSince",
                        "lastStatusCode",
                        "missedEvents",
                        "previousSecretValidUntil",
                        "createdAt",
                        "createdBy");
        assertThat(json.get("kind").asString()).isEqualTo("managed");
        assertThat(json.get("status").asString()).isEqualTo("pending_approval");
        assertThat(json.get("interval").asString()).isEqualTo("5m");
        assertThat(json.get("createdAt").asString()).isEqualTo("2026-11-04T12:00:00Z");
        assertThat(json.get("createdBy").get("type").asString()).isEqualTo("oauth");
        assertThat(json.get("managedRef").get("workflowId").asString()).isEqualTo("wf-42");
        assertThat(json.get("lastSentAt").isNull()).isTrue();
    }

    @Test
    void everyStatusHasItsSnakeCaseWireName() {
        assertThat(List.of(AutomationStatus.values()).stream().map(s -> tree(s).asString()))
                .containsExactly("active", "paused", "pending_approval", "failing", "too_large", "disabled");
    }

    @Test
    void intervalsAreTheFiveTheFormOffers() {
        assertThat(List.of(CheckInterval.values()).stream().map(i -> tree(i).asString()))
                .containsExactly("1m", "5m", "15m", "1h", "1d");
    }

    @Test
    void aCreateWithOnlyTheRequiredFieldsTakesTheFormDefaults() {
        CreateAutomationRequest request = JSON.readValue("""
                {"name":"Thumbnails","connectionId":"%s","bucket":"photos","prefix":"raw/",
                 "targetUrl":"https://hooks.example.com/thumbs"}""".formatted(CONNECTION), CreateAutomationRequest.class);

        assertThat(request.recursive()).isTrue();
        assertThat(request.interval()).isEqualTo(CheckInterval.FIVE_MINUTES);
        assertThat(request.linkMinutes()).isEqualTo(60);
        assertThat(request.signatureEnabled()).isTrue();
        assertThat(request.secret()).isNull();
        assertThat(request.header()).isNull();
        assertThat(request.managedBy()).isNull();
    }

    @Test
    void theNodesCreateReadsItsManagedFields() {
        CreateAutomationRequest request = JSON.readValue("""
                {"name":"n8n · Invoice OCR","connectionId":"%s","bucket":"media","prefix":"inbox/",
                 "recursive":false,"glob":"*.pdf","interval":"1h","linkMinutes":0,
                 "targetUrl":"https://acme.app.n8n.cloud/webhook/abc","managedBy":"n8n",
                 "managedRef":{"workflowId":"wf-42","workflowName":"Invoice OCR"},
                 "header":{"name":"X-Api-Key","value":"k"}}""".formatted(CONNECTION), CreateAutomationRequest.class);

        assertThat(request.recursive()).isFalse();
        assertThat(request.interval()).isEqualTo(CheckInterval.ONE_HOUR);
        assertThat(request.linkMinutes()).isZero();
        assertThat(request.managedBy()).isEqualTo(ManagedBy.N8N);
        assertThat(request.managedRef().workflowName()).isEqualTo("Invoice OCR");
        assertThat(request.header().name()).isEqualTo("X-Api-Key");
    }

    @Test
    void anIntervalTheFormDoesNotOfferIsRefusedAtParsing() {
        assertThatThrownBy(() -> JSON.readValue("{\"interval\":\"2m\"}", CreateAutomationRequest.class))
                .isInstanceOf(JacksonException.class);
    }

    @Test
    void theCreatedResponseNestsTheAutomationBesideTheSecret() {
        JsonNode json = tree(new CreatedAutomationResponse(
                managedAutomation(), "whsec_abc", "https://app.streamvessel.com/automations"));

        assertThat(json.propertyNames()).containsExactlyInAnyOrder("automation", "secret", "approvalUrl");
        assertThat(json.get("automation").get("id").asString()).isEqualTo(ID.toString());
    }

    @Test
    void thePayloadUsesThePublishedFieldNames() {
        JsonNode json = tree(new WebhookPayload(
                EventType.OBJECT_CREATED,
                "evt_01JC",
                AT,
                ID,
                CONNECTION,
                "media",
                "inbox/invoice-42.pdf",
                "invoice-42.pdf",
                "inbox/",
                182044L,
                "\"9b2c\"",
                "application/pdf",
                AT,
                EventSource.SCAN,
                "https://app.streamvessel.com/s3-explorer?open=x",
                "https://media.s3.amazonaws.com/inbox/invoice-42.pdf?X-Amz-Signature=x",
                AT.plusSeconds(3600)));

        assertThat(json.propertyNames())
                .containsExactlyInAnyOrder(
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
                        "downloadUrlExpiresAt");
        assertThat(json.get("type").asString()).isEqualTo("object.created");
        assertThat(json.get("source").asString()).isEqualTo("scan");
        assertThat(json.get("downloadUrlExpiresAt").asString()).isEqualTo("2026-11-04T13:00:00Z");
        assertThat(json.get("size").asLong()).isEqualTo(182044L);
    }

    @Test
    void aTestWithNoFileAndNoLinkLeavesThoseFieldsOut() {
        JsonNode json = tree(new WebhookPayload(
                EventType.AUTOMATION_TEST,
                "evt_1",
                AT,
                ID,
                CONNECTION,
                "media",
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                EventSource.TEST,
                null,
                null,
                null));

        assertThat(json.propertyNames())
                .containsExactlyInAnyOrder(
                        "type", "id", "occurredAt", "subscriptionId", "connectionId", "bucket", "source");
        assertThat(json.get("type").asString()).isEqualTo("automation.test");
    }

    @Test
    void aDeliveryReadsAsTheDetailsPanelShowsIt() {
        JsonNode json = tree(new DeliveryResponse(
                ID,
                "evt_01JC",
                AT,
                "raw/IMG_2291.jpg",
                4_200_000L,
                false,
                DeliveryStatus.PENDING,
                502,
                "Bad Gateway",
                1200L,
                3,
                6,
                AT,
                AT.plusSeconds(1800)));

        assertThat(json.get("status").asString()).isEqualTo("pending");
        assertThat(json.get("eventId").asString()).isEqualTo("evt_01JC");
        assertThat(json.get("attempt").asInt()).isEqualTo(3);
        assertThat(json.get("maxAttempts").asInt()).isEqualTo(6);
        assertThat(json.get("nextAttemptAt").asString()).isEqualTo("2026-11-04T12:30:00Z");
    }

    @Test
    void activityNamesItsActionsInSnakeCase() {
        JsonNode json = tree(new ActivityResponse(List.of(new ActivityResponse.ActivityEntry(
                AT, ActivityAction.SECRET_REVEALED, new ActorDto(ActorType.WEB, null, null)))));

        assertThat(json.get("items").get(0).get("action").asString()).isEqualTo("secret_revealed");
        assertThat(json.get("items").get(0).get("actor").get("type").asString()).isEqualTo("web");
    }

    @Test
    void addressResultsCarryTheirCounts() {
        assertThat(tree(new RemovedAddressResult(2))
                        .get("automationsWaitingForApproval")
                        .asInt())
                .isEqualTo(2);
        JsonNode approved =
                tree(new ApprovedAddressResult(new ApprovedAddressResponse(ID, "crm.example.org", AT, 1, 0), 1));
        assertThat(approved.get("automationsStarted").asInt()).isEqualTo(1);
        assertThat(approved.get("address").get("host").asString()).isEqualTo("crm.example.org");
    }

    @Test
    void anErrorCarriesItsCodeAtTheTopLevelAndInFieldErrors() {
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(WebhookErrorCode.AutomationManaged.status().value());
        body.setErrorCode(WebhookErrorCode.AutomationManaged.name());
        body.setMessage("This automation is managed by n8n; change it in the workflow.");
        body.getFieldErrors().add(FieldError.of(null, WebhookErrorCode.AutomationManaged.name()));

        JsonNode json = tree(body);

        assertThat(json.get("httpStatus").asInt()).isEqualTo(409);
        assertThat(json.get("errorCode").asString()).isEqualTo("AutomationManaged");
        assertThat(json.get("fieldErrors").get(0).get("errorCode").asString()).isEqualTo("AutomationManaged");
    }

    @Test
    void eachRefusalHasTheStatusTheContractNames() {
        assertThat(WebhookErrorCode.AutomationsNotAllowed.status().value()).isEqualTo(403);
        assertThat(WebhookErrorCode.WebSessionRequired.status().value()).isEqualTo(403);
        assertThat(WebhookErrorCode.AddressNotApproved.status().value()).isEqualTo(409);
        assertThat(WebhookErrorCode.FolderTooLarge.status().value()).isEqualTo(409);
        assertThat(WebhookErrorCode.AutomationLimit.status().value()).isEqualTo(409);
        assertThat(WebhookErrorCode.PrivateAddress.status().value()).isEqualTo(400);
        assertThat(WebhookErrorCode.ReceiverAuthRequired.status().value()).isEqualTo(400);
    }
}
