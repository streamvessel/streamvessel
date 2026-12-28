package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.hamcrest.Matchers.startsWith;

import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenPurpose;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.MintedToken;
import com.streamvessel.be.security.client.ClientTokenService;
import com.streamvessel.be.webhook.WebhookTokenSweeper;
import com.streamvessel.be.webhook.delivery.WebhookTransport;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import io.restassured.specification.RequestSpecification;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * Automations over a real socket: the session and the MCP bearer, the automations permission
 * tiers, address approval, managed versus custom refusals and cross-user 404s.
 */
class WebhookE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "automations-owner@test.com";
    private static final String STRANGER = "automations-stranger@test.com";
    private static final String BUCKET = "automations-bucket";
    private static final String HOOKS = "hooks.example.test";
    private static final String N8N = "acme.n8n.test";

    @Autowired
    private McpTokenService mcpTokenService;

    @Autowired
    private McpAccessTokenRepository mcpAccessTokenRepository;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private WebhookTokenSweeper tokenSweeper;

    @Autowired
    private ClientTokenService clientTokenService;

    @Autowired
    private RecordingWebhookTarget webhookTarget;

    private Long ownerId;
    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        jdbc.update("delete from webhook_delivery");
        jdbc.update("delete from webhook_event");
        jdbc.update("delete from webhook_activity");
        jdbc.update("delete from webhook_subscription");
        jdbc.update("delete from webhook_trusted_host");
        mcpAccessTokenRepository.deleteAll();
        ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "automations");
        session = login(OWNER);
        webhookTarget.clear();
    }

    // ---- helpers ----------------------------------------------------------------------------

    private String token(McpAutomationPermission automations, McpTokenScope... scopes) {
        MintedToken minted = mcpTokenService.mint(
                ownerId,
                "n8n",
                McpScope.READ.filePermissions(),
                null,
                List.of(scopes),
                automations,
                McpTokenPurpose.AUTOMATION);
        return minted.plaintext();
    }

    private static RequestSpecification bearer(String token) {
        return given().header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
    }

    private Map<String, Object> form(String host) {
        Map<String, Object> body = new HashMap<>();
        body.put("name", "Thumbnails");
        body.put("connectionId", connectionId.toString());
        body.put("bucket", BUCKET);
        body.put("prefix", "raw");
        body.put("targetUrl", "https://" + host + "/hook");
        return body;
    }

    private Map<String, Object> managedForm() {
        Map<String, Object> body = form(N8N);
        body.put("managedBy", "n8n");
        body.put("managedRef", Map.of("workflowId", "wf-42", "workflowName", "Invoice OCR"));
        return body;
    }

    private String createAsSession(Map<String, Object> body) {
        return as(session)
                .contentType(ContentType.JSON)
                .body(body)
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .extract()
                .path("automation.id");
    }

    private String createWithToken(String token, Map<String, Object> body) {
        return bearer(token)
                .contentType(ContentType.JSON)
                .body(body)
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .extract()
                .path("automation.id");
    }

    // ---- the web session --------------------------------------------------------------------

    @Test
    void theWebAppCreatesAnActiveAutomationAndApprovesItsHostInTheSameStep() {
        as(session)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .body("automation.status", equalTo("active"))
                .body("automation.prefix", equalTo("raw/"))
                .body("automation.interval", equalTo("5m"))
                .body("automation.kind", equalTo("custom"))
                .body("automation.createdBy.type", equalTo("web"))
                .body("secret", startsWith("whsec_"))
                .body("approvalUrl", nullValue());

        as(session)
                .get("/api/webhooks/addresses")
                .then()
                .statusCode(200)
                .body("items.host", containsInAnyOrder(HOOKS))
                .body("items[0].automations", equalTo(1));
    }

    @Test
    void theSecretCanBeRevealedAgainAndRotationKeepsTheOldOneForADay() {
        String secret = as(session)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .extract()
                .path("secret");
        String id = as(session).get("/api/webhooks").then().extract().path("items[0].id");

        as(session)
                .post("/api/webhooks/{id}/secret/reveal", id)
                .then()
                .statusCode(200)
                .body("secret", equalTo(secret))
                .body("previousSecretValidUntil", nullValue());
        String rotated = as(session)
                .post("/api/webhooks/{id}/secret/rotate", id)
                .then()
                .statusCode(200)
                .body("previousSecretValidUntil", notNullValue())
                .extract()
                .path("secret");
        assertThat(rotated).startsWith("whsec_").isNotEqualTo(secret);

        as(session)
                .get("/api/webhooks/{id}/activity", id)
                .then()
                .statusCode(200)
                .body("items.action", hasItem("secret_revealed"))
                .body("items.action", hasItem("secret_rotated"));
    }

    @Test
    void theReceiverAlwaysKeepsASignatureOrAHeader() {
        String id = createAsSession(form(HOOKS));

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("name", "Host", "value", "evil.test"))
                .put("/api/webhooks/{id}/header", id)
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("HeaderNotAllowed"));
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("name", "X-Api-Key", "value", "k3Fq"))
                .put("/api/webhooks/{id}/header", id)
                .then()
                .statusCode(200)
                .body("headerName", equalTo("X-Api-Key"));

        Map<String, Object> off = form(HOOKS);
        off.put("recursive", true);
        off.put("interval", "5m");
        off.put("linkMinutes", 60);
        off.put("signatureEnabled", false);
        as(session)
                .contentType(ContentType.JSON)
                .body(off)
                .put("/api/webhooks/{id}", id)
                .then()
                .statusCode(200)
                .body("signatureEnabled", equalTo(false));
        as(session)
                .delete("/api/webhooks/{id}/header", id)
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ReceiverAuthRequired"));
    }

    @Test
    void refusalsCarryTheirCodeAtTheTopAndPerField() {
        Map<String, Object> plainHttp = form(HOOKS);
        plainHttp.put("targetUrl", "http://" + HOOKS + "/hook");
        as(session)
                .contentType(ContentType.JSON)
                .body(plainHttp)
                .post("/api/webhooks")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ValidationFailed"))
                .body("fieldErrors.field", hasItem("targetUrl"));

        Map<String, Object> badInterval = form(HOOKS);
        badInterval.put("interval", "2m");
        as(session)
                .contentType(ContentType.JSON)
                .body(badInterval)
                .post("/api/webhooks")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ValidationFailed"))
                .body("fieldErrors[0].field", equalTo("interval"));

        Map<String, Object> privateTarget = form("10.0.0.7");
        as(session)
                .contentType(ContentType.JSON)
                .body(privateTarget)
                .post("/api/webhooks")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("PrivateAddress"));

        as(session)
                .contentType(ContentType.JSON)
                .body(managedForm())
                .post("/api/webhooks")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ManagedNeedsToken"));
    }

    @Test
    void anotherUsersAutomationIsNotFound() {
        String id = createAsSession(form(HOOKS));
        seedUser(STRANGER);
        Session stranger = login(STRANGER);

        as(stranger).get("/api/webhooks/{id}", id).then().statusCode(404);
        as(stranger).post("/api/webhooks/{id}/pause", id).then().statusCode(404);
        as(stranger).delete("/api/webhooks/{id}", id).then().statusCode(404);
        as(stranger).get("/api/webhooks").then().statusCode(200).body("total", equalTo(0));
        as(session).get("/api/webhooks/{id}", id).then().statusCode(200);
    }

    // ---- tokens -----------------------------------------------------------------------------

    @Test
    void theAutomationsPermissionIsItsOwnLadder() {
        createAsSession(form(HOOKS));

        bearer(token(McpAutomationPermission.NONE))
                .get("/api/webhooks")
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("AutomationsNotAllowed"));

        String view = token(McpAutomationPermission.VIEW);
        bearer(view).get("/api/webhooks").then().statusCode(200).body("total", equalTo(1));
        bearer(view)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("AutomationsNotAllowed"));

        bearer("svmcp_not-a-token").get("/api/webhooks").then().statusCode(401);
    }

    @Test
    void aTokensNewHostWaitsForTheUserToApproveIt() {
        String manage = token(McpAutomationPermission.MANAGE);
        bearer(manage)
                .contentType(ContentType.JSON)
                .body(form(N8N))
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .body("automation.status", equalTo("pending_approval"))
                .body("automation.createdBy.type", equalTo("token"))
                .body("approvalUrl", notNullValue());

        bearer(manage)
                .contentType(ContentType.JSON)
                .body(Map.of("host", N8N, "confirmation", N8N))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("WebSessionRequired"));
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", N8N, "confirmation", "acme.n8n.tset"))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ConfirmationMismatch"));
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", N8N, "confirmation", "ACME.n8n.test"))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(201)
                .body("automationsStarted", equalTo(1));

        bearer(manage).get("/api/webhooks").then().body("items[0].status", equalTo("active"));
        // Approved once, trusted for the next automation on the same host.
        bearer(manage)
                .contentType(ContentType.JSON)
                .body(form(N8N))
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .body("automation.status", equalTo("active"));
    }

    /** Trusting a host from the web form also starts what a token set up there earlier. */
    @Test
    void aTokensWaitingAutomationStartsWhenTheWebAppApprovesItsHost() {
        String waiting = createWithToken(token(McpAutomationPermission.MANAGE), form(N8N));

        createAsSession(form(N8N));

        as(session).get("/api/webhooks/{id}", waiting).then().body("status", equalTo("active"));
    }

    @Test
    void removingAnAddressStopsItsAutomationsUntilItIsApprovedAgain() {
        String id = createAsSession(form(HOOKS));
        String addressId =
                as(session).get("/api/webhooks/addresses").then().extract().path("items[0].id");

        as(session)
                .delete("/api/webhooks/addresses/{id}", addressId)
                .then()
                .statusCode(200)
                .body("automationsWaitingForApproval", equalTo(1));
        as(session).get("/api/webhooks/{id}", id).then().body("status", equalTo("pending_approval"));
        for (String action : List.of("pause", "resume")) {
            as(session)
                    .post("/api/webhooks/{id}/" + action, id)
                    .then()
                    .statusCode(409)
                    .body("errorCode", equalTo("AddressNotApproved"));
        }

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", HOOKS, "confirmation", HOOKS))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(201)
                .body("automationsStarted", equalTo(1));
        as(session).get("/api/webhooks/{id}", id).then().body("status", equalTo("active"));
    }

    @Test
    void aManagedAutomationIsChangedInN8nNotHere() {
        String node = token(McpAutomationPermission.MANAGE);
        String id = createWithToken(node, managedForm());

        as(session)
                .get("/api/webhooks/{id}", id)
                .then()
                .body("kind", equalTo("managed"))
                .body("managedRef.workflowName", equalTo("Invoice OCR"));
        Map<String, Object> edit = form(N8N);
        edit.put("recursive", true);
        edit.put("interval", "5m");
        edit.put("linkMinutes", 60);
        edit.put("signatureEnabled", true);
        as(session)
                .contentType(ContentType.JSON)
                .body(edit)
                .put("/api/webhooks/{id}", id)
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("AutomationManaged"));
        as(session).post("/api/webhooks/{id}/secret/reveal", id).then().statusCode(409);
        as(session).post("/api/webhooks/{id}/secret/rotate", id).then().statusCode(409);

        // The node that made it may rotate in place.
        bearer(node).post("/api/webhooks/{id}/secret/rotate", id).then().statusCode(200);
        as(session).delete("/api/webhooks/{id}", id).then().statusCode(204);
        as(session).get("/api/webhooks/{id}", id).then().statusCode(404);
    }

    @Test
    void aScopedTokenSeesAndCreatesOnlyInsideItsPlaces() {
        UUID other = seedConnection(ownerId, "other");
        createAsSession(form(HOOKS));
        McpTokenScope place = new McpTokenScope();
        place.setConnectionId(other);
        String scoped = token(McpAutomationPermission.MANAGE, place);

        bearer(scoped).get("/api/webhooks").then().statusCode(200).body("total", equalTo(0));
        bearer(scoped)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(404);
    }

    @Test
    void revokingATokenDeletesTheAutomationsItMade() {
        String node = token(McpAutomationPermission.MANAGE);
        String id = createWithToken(node, form(N8N));
        UUID tokenId = mcpAccessTokenRepository.findAll().getFirst().getId();

        assertThat(mcpTokenService.revoke(ownerId, tokenId)).isTrue();

        as(session).get("/api/webhooks/{id}", id).then().statusCode(404);
    }

    @Test
    void aTestSendsAMatchingFileSignedWithAFreshLinkAndRecordsIt() {
        freshBucket(BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key("raw/new.pdf"), RequestBody.fromString("new"));
        adminS3().putObject(b -> b.bucket(BUCKET).key("elsewhere/newer.pdf"), RequestBody.fromString("x"));
        JsonPath created = as(session)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(201)
                .extract()
                .jsonPath();
        String id = created.getString("automation.id");
        String secret = created.getString("secret");

        String deliveryId = as(session)
                .post("/api/webhooks/{id}/test", id)
                .then()
                .statusCode(200)
                .body("delivered", equalTo(true))
                .body("statusCode", equalTo(204))
                .body("key", equalTo("raw/new.pdf"))
                .body("deliveryId", notNullValue())
                .extract()
                .path("deliveryId");

        RecordingWebhookTarget.Request sent = webhookTarget.last();
        assertThat(sent.purpose()).isEqualTo(WebhookTransport.Purpose.TEST);
        assertThat(sent.uri()).hasToString("https://" + HOOKS + "/hook");
        assertThat(sent.signedWith(secret)).isTrue();
        JsonPath payload = JsonPath.from(sent.body());
        assertThat(payload.getString("type")).isEqualTo("object.created");
        assertThat(payload.getString("source")).isEqualTo("test");
        assertThat(payload.getString("subscriptionId")).isEqualTo(id);
        assertThat(payload.getString("name")).isEqualTo("new.pdf");
        assertThat(sent.headers()).containsEntry("webhook-id", payload.getString("id"));
        assertThat(payload.getString("downloadUrl")).isNotBlank();

        as(session)
                .get("/api/webhooks/{id}/deliveries", id)
                .then()
                .statusCode(200)
                .body("items[0].id", equalTo(deliveryId))
                .body("items[0].test", equalTo(true))
                .body("items[0].status", equalTo("delivered"))
                .body("items[0].key", equalTo("raw/new.pdf"));
    }

    @Test
    void aTestWithNoMatchingFileSendsAnAutomationTestAndReportsTheAnswer() {
        freshBucket(BUCKET);
        webhookTarget.answer(503);
        String id = createAsSession(form(HOOKS));

        as(session)
                .post("/api/webhooks/{id}/test", id)
                .then()
                .statusCode(200)
                .body("delivered", equalTo(false))
                .body("statusCode", equalTo(503))
                .body("reason", equalTo("Service Unavailable"))
                .body("key", nullValue());

        JsonPath payload = JsonPath.from(webhookTarget.last().body());
        assertThat(payload.getString("type")).isEqualTo("automation.test");
        assertThat(payload.getString("key")).isNull();
        as(session)
                .get("/api/webhooks/{id}/deliveries?status=failed", id)
                .then()
                .body("items[0].status", equalTo("dead"))
                .body("items[0].statusCode", equalTo(503));
    }

    @Test
    void aDeliveredTestEndsAFailingWindowAndAFailedOneLeavesIt() {
        freshBucket(BUCKET);
        String id = createAsSession(form(HOOKS));
        jdbc.update(
                "update webhook_subscription set status = 'FAILING', failing_since = now() - interval '2 days'"
                        + " where id = ?::uuid",
                id);

        String failingSince =
                as(session).get("/api/webhooks/{id}", id).then().extract().path("failingSince");

        webhookTarget.answer(500);
        as(session).post("/api/webhooks/{id}/test", id).then().statusCode(200).body("delivered", equalTo(false));
        as(session)
                .get("/api/webhooks/{id}", id)
                .then()
                .body("status", equalTo("failing"))
                .body("failingSince", equalTo(failingSince));

        as(session).post("/api/webhooks/{id}/test", id).then().statusCode(200).body("delivered", equalTo(true));
        as(session)
                .get("/api/webhooks/{id}", id)
                .then()
                .body("status", equalTo("active"))
                .body("failingSince", nullValue());
    }

    @Test
    void aFailedTestOfAWorkingAutomationDoesNotStartAFailingWindow() {
        freshBucket(BUCKET);
        String id = createAsSession(form(HOOKS));
        webhookTarget.answer(500);

        as(session).post("/api/webhooks/{id}/test", id).then().statusCode(200).body("delivered", equalTo(false));

        as(session)
                .get("/api/webhooks/{id}", id)
                .then()
                .body("status", equalTo("active"))
                .body("failingSince", nullValue());
    }

    @Test
    void aViewTokenCannotRunEitherTest() {
        String id = createAsSession(form(HOOKS));
        String view = token(McpAutomationPermission.VIEW);
        Map<String, Object> draft = form(HOOKS);
        draft.put("secret", "whsec_" + Base64.getEncoder().encodeToString(new byte[32]));

        bearer(view)
                .post("/api/webhooks/{id}/test", id)
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("AutomationsNotAllowed"));
        bearer(view)
                .contentType(ContentType.JSON)
                .body(draft)
                .post("/api/webhooks/test")
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("AutomationsNotAllowed"));
        assertThat(webhookTarget.requests()).isEmpty();
    }

    @Test
    void aFolderScopedTokensDraftTestOutsideItsFolderIsNotFound() {
        freshBucket(BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key("other/secret.pdf"), RequestBody.fromString("x"));
        McpTokenScope place = new McpTokenScope();
        place.setConnectionId(connectionId);
        place.setBucket(BUCKET);
        place.setKeyPrefix("raw/");
        String scoped = token(McpAutomationPermission.MANAGE, place);
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", HOOKS, "confirmation", HOOKS))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(201);
        Map<String, Object> outside = form(HOOKS);
        outside.put("prefix", "other/");
        outside.put("secret", "whsec_" + Base64.getEncoder().encodeToString(new byte[32]));

        bearer(scoped)
                .contentType(ContentType.JSON)
                .body(outside)
                .post("/api/webhooks/test")
                .then()
                .statusCode(404);
        assertThat(webhookTarget.requests()).isEmpty();
    }

    @Test
    void aTokensTestGoesOnlyToAnApprovedAddress() {
        String node = token(McpAutomationPermission.MANAGE);
        String id = createWithToken(node, form(N8N));

        bearer(node)
                .post("/api/webhooks/{id}/test", id)
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("AddressNotApproved"));
        assertThat(webhookTarget.requests()).isEmpty();
    }

    @Test
    void aDraftTestIsSignedOnlyWithTheFormsOwnSecretAndApprovesTheHost() {
        freshBucket(BUCKET);
        String secret = "whsec_" + Base64.getEncoder().encodeToString(new byte[32]);
        Map<String, Object> draft = form(HOOKS);
        draft.put("secret", secret);

        as(session)
                .contentType(ContentType.JSON)
                .body(draft)
                .post("/api/webhooks/test")
                .then()
                .statusCode(200)
                .body("delivered", equalTo(true))
                .body("deliveryId", nullValue());

        assertThat(webhookTarget.last().signedWith(secret)).isTrue();
        assertThat(JsonPath.from(webhookTarget.last().body()).getString("subscriptionId"))
                .isNull();
        as(session).get("/api/webhooks/addresses").then().body("items.host", hasItem(HOOKS));
    }

    @Test
    void aTokensDraftTestGoesOnlyToAnApprovedAddressAndLeavesNothing() {
        freshBucket(BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key("raw/clip.mp4"), RequestBody.fromString("clip"));
        String node = token(McpAutomationPermission.MANAGE);
        String secret = "whsec_" + Base64.getEncoder().encodeToString(new byte[24]);
        Map<String, Object> listen = form(N8N);
        listen.put("targetUrl", "https://" + N8N + "/webhook-test/abc");
        listen.put("secret", secret);

        bearer(node)
                .contentType(ContentType.JSON)
                .body(listen)
                .post("/api/webhooks/test")
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("AddressNotApproved"));
        assertThat(webhookTarget.requests()).isEmpty();
        as(session).get("/api/webhooks/addresses").then().body("items", empty());

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("host", N8N, "confirmation", N8N))
                .post("/api/webhooks/addresses")
                .then()
                .statusCode(201);
        bearer(node)
                .contentType(ContentType.JSON)
                .body(listen)
                .post("/api/webhooks/test")
                .then()
                .statusCode(200)
                .body("delivered", equalTo(true))
                .body("key", equalTo("raw/clip.mp4"))
                .body("deliveryId", nullValue());

        assertThat(webhookTarget.last().uri()).hasToString("https://" + N8N + "/webhook-test/abc");
        as(session).get("/api/webhooks").then().body("total", equalTo(0));
        assertThat(jdbc.queryForObject("select count(*) from webhook_event", Long.class))
                .isZero();
    }

    @Test
    void expiryDeletesTheAutomationsATokenMadeAndOnlyThose() {
        MintedToken expiring = mcpTokenService.mint(
                ownerId,
                "old n8n",
                McpScope.READ.filePermissions(),
                null,
                List.of(),
                McpAutomationPermission.MANAGE,
                McpTokenPurpose.AUTOMATION);
        String gone = createWithToken(expiring.plaintext(), form(N8N));
        String kept = createWithToken(token(McpAutomationPermission.MANAGE), form(N8N));
        String fromSession = createAsSession(form(HOOKS));
        jdbc.update(
                "update mcp_access_token set expires_at = now() - interval '1 day' where id = ?",
                expiring.token().getId());

        tokenSweeper.sweep();

        as(session).get("/api/webhooks/{id}", gone).then().statusCode(404);
        as(session).get("/api/webhooks/{id}", kept).then().statusCode(200);
        as(session).get("/api/webhooks/{id}", fromSession).then().statusCode(200);
    }

    @Test
    void aFolderScopedTokenWatchesOnlyInsideItsFolder() {
        McpTokenScope place = new McpTokenScope();
        place.setConnectionId(connectionId);
        place.setBucket(BUCKET);
        place.setKeyPrefix("raw/");
        String scoped = token(McpAutomationPermission.MANAGE, place);
        Map<String, Object> outside = form(HOOKS);
        outside.put("prefix", "other/");
        createAsSession(outside);

        Map<String, Object> inside = form(HOOKS);
        inside.put("prefix", "raw/sub/");
        createWithToken(scoped, inside);
        bearer(scoped)
                .contentType(ContentType.JSON)
                .body(outside)
                .post("/api/webhooks")
                .then()
                .statusCode(404);
        bearer(scoped)
                .get("/api/webhooks")
                .then()
                .statusCode(200)
                .body("total", equalTo(1))
                .body("items[0].prefix", equalTo("raw/sub/"));
    }

    @Test
    void theExtensionsTokenIsRefused() {
        String extension = clientTokenService.mint(ownerId).plaintext();

        bearer(extension)
                .get("/api/webhooks")
                .then()
                .statusCode(403)
                .body("errorCode", equalTo("AutomationsNotAllowed"));
    }

    @Test
    void anIdThatIsNotAUuidIsAValidationFailure() {
        as(session)
                .get("/api/webhooks/not-a-uuid")
                .then()
                .statusCode(400)
                .body("errorCode", equalTo("ValidationFailed"))
                .body("fieldErrors[0].field", equalTo("id"))
                .body("fieldErrors[0].errorCode", equalTo("InvalidValue"));
    }

    @Test
    void theUserCanSetTheirOwnSecretAndRevealAndRemoveTheHeader() {
        String id = createAsSession(form(HOOKS));
        String own = "whsec_bXktb3duLXJlY2VpdmVyLXNlY3JldC0wMTIzNDU2Nzg5YWJjZGVm";

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("secret", own))
                .put("/api/webhooks/{id}/secret", id)
                .then()
                .statusCode(204);
        as(session).post("/api/webhooks/{id}/secret/reveal", id).then().body("secret", equalTo(own));

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("name", "X-Api-Key", "value", "k3Fq"))
                .put("/api/webhooks/{id}/header", id)
                .then()
                .statusCode(200);
        as(session)
                .post("/api/webhooks/{id}/header/reveal", id)
                .then()
                .statusCode(200)
                .body("name", equalTo("X-Api-Key"))
                .body("value", equalTo("k3Fq"));
        as(session).delete("/api/webhooks/{id}/header", id).then().statusCode(204);
        as(session)
                .post("/api/webhooks/{id}/header/reveal", id)
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("NoHeader"));
    }

    @Test
    void aUserHasAtMost25Automations() {
        for (int i = 0; i < 25; i++) {
            createAsSession(form(HOOKS));
        }

        as(session)
                .contentType(ContentType.JSON)
                .body(form(HOOKS))
                .post("/api/webhooks")
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("AutomationLimit"));
    }
}
