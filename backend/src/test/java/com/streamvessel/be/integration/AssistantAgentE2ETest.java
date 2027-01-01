package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.FakeAiService;
import com.streamvessel.be.security.client.ClientTokenService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import io.restassured.http.ContentType;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.TestPropertySource;
import software.amazon.awssdk.core.sync.RequestBody;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The assistant over a real socket: AG-UI events over server-sent events, a fake AI service on
 * loopback (named in app.assistant.private-hosts, as a dedicated install would name its own), and
 * real storage. The first read of a bucket waits for the user, a change that cannot be undone waits,
 * the stream stays alive while the model thinks, and a client that leaves stops the run.
 */
@TestPropertySource(properties = "app.assistant.private-hosts=localhost")
class AssistantAgentE2ETest extends AbstractS3E2ETest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String EMAIL = "assistant-owner@test.com";
    private static final String BUCKET = "assistant-e2e";
    private static final String OTHER_BUCKET = "assistant-e2e-other";

    @LocalServerPort
    private int port;

    /** Runs that hang on purpose: never on the common pool, which has one thread on a small CI runner. */
    private static final java.util.concurrent.ExecutorService BACKGROUND =
            java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor();

    private FakeAiService fake;
    private Long userId;
    private UUID connectionId;
    private UUID aiServiceId;

    @Autowired
    private S3ClientProvider s3ClientProvider;

    @Autowired
    private ClientTokenService clientTokenService;

    private Session session;

    @BeforeEach
    void seed() throws Exception {
        freshBucket(BUCKET);
        freshBucket(OTHER_BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key("a.txt"), RequestBody.fromString("first"));
        adminS3().putObject(b -> b.bucket(BUCKET).key("b.txt"), RequestBody.fromString("second"));
        adminS3().putObject(b -> b.bucket(OTHER_BUCKET).key("c.txt"), RequestBody.fromString("third"));
        userId = seedUser(EMAIL);
        connectionId = seedConnection(userId, "store");
        session = login(EMAIL);
        fake = new FakeAiService();
        aiServiceId = UUID.fromString(as(session)
                .contentType(ContentType.JSON)
                .body(JSON.createObjectNode()
                        .put("kind", "OPENAI_COMPATIBLE")
                        .put("name", "fake")
                        .put("baseUrl", fake.url("/v1").toString())
                        .put("model", "m")
                        .put("apiKey", "k")
                        .toString())
                .when()
                .post("/api/assistant/ai-services")
                .then()
                .statusCode(201)
                .extract()
                .path("id"));
        // A new user's buckets ask before the first read; most tests start where reads run.
        allowReading(BUCKET);
    }

    private void allowReading(String bucket) {
        as(session)
                .contentType(ContentType.JSON)
                .body(JSON.createObjectNode()
                        .put("aiServiceId", aiServiceId.toString())
                        .put("connectionId", connectionId.toString())
                        .put("bucket", bucket)
                        .toString())
                .when()
                .put("/api/assistant/bucket-permissions")
                .then()
                .statusCode(200);
    }

    @AfterEach
    void stopFake() {
        fake.close();
    }

    // --- scripted answers, in OpenAI Chat Completions form ---------------------------------------

    private void says(String text) {
        saysAfter(0, text);
    }

    private void saysAfter(long delayMillis, String text) {
        fake.answeringAfter(
                delayMillis,
                200,
                JSON.createObjectNode()
                        .put("model", "m")
                        .set(
                                "choices",
                                JSON.createArrayNode()
                                        .add(JSON.createObjectNode()
                                                .put("finish_reason", "stop")
                                                .set(
                                                        "message",
                                                        JSON.createObjectNode()
                                                                .put("role", "assistant")
                                                                .put("content", text))))
                        .toString());
    }

    private void calls(String id, String tool, ObjectNode arguments) {
        callsAfter(0, id, tool, arguments);
    }

    private void callsAfter(long delayMillis, String id, String tool, ObjectNode arguments) {
        arguments.put("connectionId", connectionId.toString());
        ObjectNode call = JSON.createObjectNode().put("id", id).put("type", "function");
        call.putObject("function").put("name", tool).put("arguments", arguments.toString());
        ObjectNode message = JSON.createObjectNode().put("role", "assistant");
        message.putNull("content");
        message.putArray("tool_calls").add(call);
        fake.answeringAfter(
                delayMillis,
                200,
                JSON.createObjectNode()
                        .put("model", "m")
                        .set(
                                "choices",
                                JSON.createArrayNode()
                                        .add(JSON.createObjectNode()
                                                .put("finish_reason", "tool_calls")
                                                .set("message", message)))
                        .toString());
    }

    private static ObjectNode args() {
        return JSON.createObjectNode();
    }

    // --- runs --------------------------------------------------------------------------------------

    private String input(String threadId, String bucket, ObjectNode lastMessage) {
        ObjectNode input = JSON.createObjectNode()
                .put("threadId", threadId)
                .put("runId", UUID.randomUUID().toString());
        input.putArray("messages").add(lastMessage);
        input.putObject("forwardedProps")
                .put("__copilotkitRequestId", "ignored")
                .putObject("explorer")
                .put("connectionId", connectionId.toString())
                .put("bucket", bucket)
                .put("prefix", "");
        return input.toString();
    }

    private String run(String threadId, String bucket, ObjectNode lastMessage) {
        return as(session)
                .contentType(ContentType.JSON)
                .accept("text/event-stream")
                .body(input(threadId, bucket, lastMessage))
                .when()
                .post("/api/assistant/agent")
                .then()
                .statusCode(200)
                .header("X-Accel-Buffering", "no")
                .contentType(org.hamcrest.Matchers.startsWith("text/event-stream"))
                .extract()
                .asString();
    }

    private String say(String threadId, String bucket, String text) {
        return run(
                threadId,
                bucket,
                JSON.createObjectNode().put("id", "u").put("role", "user").put("content", text));
    }

    private String answer(String threadId, String bucket, JsonNode card, String decision) {
        return run(
                threadId,
                bucket,
                JSON.createObjectNode()
                        .put("id", "t")
                        .put("role", "tool")
                        .put(
                                "toolCallId",
                                "confirm-" + card.path("confirmationId").asString())
                        .put(
                                "content",
                                JSON.createObjectNode()
                                        .put(
                                                "confirmationId",
                                                card.path("confirmationId").asString())
                                        .put("choice", decision)
                                        .toString()));
    }

    private static List<JsonNode> events(String stream) {
        List<JsonNode> events = new ArrayList<>();
        for (String line : stream.split("\n")) {
            if (line.startsWith("data:")) {
                events.add(JSON.readTree(line.substring("data:".length()).strip()));
            }
        }
        return events;
    }

    private static List<String> types(String stream) {
        return events(stream).stream()
                .map(event -> event.path("type").asString())
                .toList();
    }

    /** The confirm_change card the stream ended on, or null when it asked nothing. */
    private static JsonNode card(String stream) {
        List<JsonNode> events = events(stream);
        String id = events.stream()
                .filter(event -> event.path("type").asString().equals("TOOL_CALL_START")
                        && event.path("toolCallName").asString().equals("confirm_change"))
                .map(event -> event.path("toolCallId").asString())
                .findFirst()
                .orElse(null);
        if (id == null) {
            return null;
        }
        JsonNode finished = events.getLast();
        assertThat(finished.path("type").asString()).isEqualTo("RUN_FINISHED");
        assertThat(finished.path("outcome").path("pendingToolCallIds").get(0).asString())
                .isEqualTo(id);
        return events.stream()
                .filter(event -> event.path("type").asString().equals("TOOL_CALL_ARGS")
                        && event.path("toolCallId").asString().equals(id))
                .map(event -> JSON.readTree(event.path("delta").asString()))
                .findFirst()
                .orElseThrow();
    }

    /** Puts the runs on an Azure connection of the account, over a new container. */
    private StorageGateway connectAzure(String container) {
        connectionId = seedAzureConnection(userId, "blobs", AzuriteSupport.KEY);
        StorageGateway storage = s3ClientProvider.azureGateway(
                AzureAccount.of(AzuriteSupport.ACCOUNT, AzuriteSupport.ENDPOINT, AzuriteSupport.KEY));
        storage.createBucket(container, null);
        return storage;
    }

    // --- tests -------------------------------------------------------------------------------------

    @Test
    void aReadRunsAtOnceAndTheAnswerStreams() {
        calls("c1", "list_objects", args().put("bucket", BUCKET));
        says("Two files.");

        String stream = say("t-read", BUCKET, "What is here?");

        assertThat(types(stream))
                .containsSubsequence(
                        "RUN_STARTED", "TOOL_CALL_START", "TOOL_CALL_RESULT", "TEXT_MESSAGE_CONTENT", "RUN_FINISHED");
        assertThat(stream).contains("Two files.");
        // The listing went back to the model, and the chat saw only a summary of it.
        assertThat(fake.last().body()).contains("a.txt");
        assertThat(events(stream).stream()
                        .filter(event -> event.path("type").asString().equals("TOOL_CALL_RESULT"))
                        .map(event -> event.path("content").asString()))
                .containsExactly("Done.");
    }

    /**
     * The desktop app's token, which no session backs. The stream's end is an ASYNC dispatch through
     * the security chain again; refused there, the connection is cut without its closing chunk, which
     * this client reports as an error, as the app's fetch does.
     */
    @Test
    void aRunOnAClientTokenEndsCleanly() throws Exception {
        says("Two files.");
        String token = clientTokenService.mint(userId).plaintext();
        ObjectNode message =
                JSON.createObjectNode().put("id", "u").put("role", "user").put("content", "What is here?");
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/be/api/assistant/agent"))
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofString(input("t-token", BUCKET, message)))
                .build();

        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());

            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(types(response.body())).endsWith("RUN_FINISHED");
        }
    }

    @Test
    void aDeleteWaitsForTheUserAndRunsOnceAllowed() {
        calls("c1", "delete_object", args().put("bucket", BUCKET).put("key", "a.txt"));

        JsonNode card = card(say("t-delete", BUCKET, "Delete a.txt"));

        assertThat(card.path("kind").asString()).isEqualTo("DELETE");
        assertThat(card.toString()).contains("Delete").contains("cannot be brought back");
        assertThat(card.path("choices").get(0).path("id").asString()).isEqualTo("ALLOW");
        assertThat(objectExists(BUCKET, "a.txt")).isTrue();

        says("Deleted.");
        String stream = answer("t-delete", BUCKET, card, "ALLOW");

        assertThat(objectExists(BUCKET, "a.txt")).isFalse();
        assertThat(stream).contains("Deleted.");
        assertThat(fake.received.stream().map(FakeAiService.Received::body).collect(Collectors.joining()))
                .doesNotContain("confirm_change");
    }

    @Test
    void anAzureContainerIsReadAndChangedLikeABucket() {
        String container = "c" + UUID.randomUUID();
        StorageGateway storage = connectAzure(container);
        allowReading(container);
        byte[] content = "first".getBytes(StandardCharsets.UTF_8);
        storage.putObject(container, "a.txt", new ByteArrayInputStream(content), ObjectAttributes.NONE, content.length);

        calls("c1", "list_objects", args().put("bucket", container));
        calls("c2", "delete_object", args().put("bucket", container).put("key", "a.txt"));
        String asked = say("t-azure", container, "Delete a.txt");

        // The model is told what the connection is, and reads the container's listing.
        assertThat(fake.last().body()).contains("Azure Blob Storage").contains("a.txt");
        JsonNode card = card(asked);
        assertThat(card.path("kind").asString()).isEqualTo("DELETE");
        assertThat(card.toString()).contains("This storage does not say whether it keeps old versions of files.");
        assertThat(card.has("offers")).isFalse();
        assertThat(storage.listKeys(container, "")).containsExactly("a.txt");

        says("Deleted.");
        answer("t-azure", container, card, "ALLOW");

        assertThat(storage.listKeys(container, "")).isEmpty();
        assertThat(fake.received.stream().map(FakeAiService.Received::body).collect(Collectors.joining()))
                .doesNotContain(AzuriteSupport.KEY);
    }

    @Test
    void theFirstReadOfABucketWaitsAndAllowLetsTheNextOneRun() {
        calls("c1", "list_objects", args().put("bucket", OTHER_BUCKET));
        JsonNode card = card(say("t-off", OTHER_BUCKET, "What is here?"));

        assertThat(card.path("kind").asString()).isEqualTo("READ");
        assertThat(card.toString()).contains("Let the assistant read ").contains("\"value\":\"fake · localhost\"");
        assertThat(fake.received.stream().map(FakeAiService.Received::body).collect(Collectors.joining()))
                .doesNotContain("c.txt");

        says("One file.");
        answer("t-off", OTHER_BUCKET, card, "ALLOW");
        assertThat(fake.last().body()).contains("c.txt");

        calls("c2", "read_object", args().put("bucket", OTHER_BUCKET).put("key", "c.txt"));
        says("It says third.");
        String stream = say("t-off-2", OTHER_BUCKET, "Open c.txt");

        assertThat(card(stream)).isNull();
        assertThat(as(session)
                        .when()
                        .get("/api/assistant/bucket-permissions")
                        .then()
                        .statusCode(200)
                        .extract()
                        .asString())
                .contains(OTHER_BUCKET);
    }

    /** A metadata change keeps the content, so it runs; a delete without versioning asks. */
    @Test
    void aMetadataChangeRunsButADeleteWithoutVersioningAsks() {
        calls(
                "c1",
                "set_object_metadata",
                args().put("bucket", BUCKET)
                        .put("key", "a.txt")
                        .set("set", JSON.createObjectNode().put("team", "red")));
        says("Tagged.");

        String tagged = say("t-auto", BUCKET, "Tag a.txt");

        assertThat(card(tagged)).isNull();
        assertThat(tagged).contains("Tagged.");

        calls("c2", "delete_object", args().put("bucket", BUCKET).put("key", "b.txt"));
        JsonNode card = card(say("t-auto", BUCKET, "Delete b.txt"));

        assertThat(card.path("kind").asString()).isEqualTo("DELETE");
        assertThat(objectExists(BUCKET, "b.txt")).isTrue();
    }

    @Test
    void aSlowAnswerKeepsTheStreamAliveWithComments() {
        fake.answeringAfter(
                5_000,
                200,
                "{\"model\":\"m\",\"choices\":[{\"finish_reason\":\"stop\",\"message\":{\"role\":\"assistant\",\"content\":\"Slow.\"}}]}");

        String stream = say("t-slow", BUCKET, "Take your time");

        assertThat(stream).contains(":keep-alive").contains("Slow.");
    }

    private int queue(String threadId, String messageId, String content) {
        return as(session)
                .contentType(ContentType.JSON)
                .body(JSON.createObjectNode()
                        .put("messageId", messageId)
                        .put("content", content)
                        .toString())
                .when()
                .post("/api/assistant/threads/" + threadId + "/messages")
                .then()
                .extract()
                .statusCode();
    }

    private void awaitRequests(int count) throws InterruptedException {
        long until = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (fake.requests() < count && System.nanoTime() < until) {
            Thread.sleep(20);
        }
        assertThat(fake.requests()).isGreaterThanOrEqualTo(count);
    }

    @Test
    void stopEndsTheRunWithoutAnErrorAndAbortsTheCall() throws Exception {
        saysAfter(30_000, "Never shown.");
        CompletableFuture<String> stream =
                CompletableFuture.supplyAsync(() -> say("t-stop", BUCKET, "Think"), BACKGROUND);
        awaitRequests(1);
        long stopped = System.nanoTime();

        as(session).when().post("/api/assistant/threads/t-stop/stop").then().statusCode(202);
        String events = stream.get(10, TimeUnit.SECONDS);

        assertThat(Duration.ofNanos(System.nanoTime() - stopped)).isLessThan(Duration.ofSeconds(5));
        assertThat(types(events)).endsWith("CUSTOM", "RUN_FINISHED");
        assertThat(events)
                .contains("\"sv.stopped\"")
                .doesNotContain("Never shown.")
                .doesNotContain("RUN_ERROR");
    }

    /** A reload, or a second tab on the same conversation, takes the run over instead of waiting for it. */
    @Test
    void aNewRunOnTheSameThreadTakesOverTheRunInProgress() throws Exception {
        saysAfter(30_000, "Never shown.");
        says("Here.");
        CompletableFuture<String> first =
                CompletableFuture.supplyAsync(() -> say("t-take", BUCKET, "Think"), BACKGROUND);
        awaitRequests(1);

        String second = say("t-take", BUCKET, "Hello again after a reload");

        assertThat(second).contains("Here.");
        JsonNode last = events(first.get(10, TimeUnit.SECONDS)).getLast();
        assertThat(last.path("type").asString()).isEqualTo("RUN_ERROR");
        assertThat(last.path("code").asString()).isEqualTo("AssistantSuperseded");
    }

    /** Starts a run over a plain socket, waits for RUN_STARTED, then closes the connection. */
    private void startAndLeave(String threadId) throws Exception {
        String cookies = session.cookies().getCookieStore().getCookies().stream()
                .map(cookie -> cookie.getName() + "=" + cookie.getValue())
                .collect(Collectors.joining("; "));
        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpResponse<InputStream> response = client.send(
                    HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/be/api/assistant/agent"))
                            .header("Content-Type", "application/json")
                            .header("Accept", "text/event-stream")
                            .header("Cookie", cookies)
                            .header("X-XSRF-TOKEN", session.csrf())
                            .POST(HttpRequest.BodyPublishers.ofString(input(
                                    threadId,
                                    BUCKET,
                                    JSON.createObjectNode()
                                            .put("id", "u")
                                            .put("role", "user")
                                            .put("content", "List"))))
                            .build(),
                    HttpResponse.BodyHandlers.ofInputStream());
            assertThat(response.statusCode()).isEqualTo(200);
            try (BufferedReader reader =
                    new BufferedReader(new InputStreamReader(response.body(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null && !line.contains("RUN_STARTED")) {
                    // Wait for the run to start, then leave.
                }
            }
        }
    }

    /** A user who reloads while the AI service is still thinking gets their place back within seconds. */
    @Test
    void aClientThatLeavesEndsItsRunWhileTheAiServiceThinks() throws Exception {
        callsAfter(30_000, "c1", "list_objects", args().put("bucket", BUCKET));
        startAndLeave("t-reload");
        long left = System.nanoTime();

        // While the run goes on, a message for its thread is queued (202, or 429 once ten wait); once it ended, 409.
        int status;
        int attempt = 0;
        do {
            Thread.sleep(250);
            status = queue("t-reload", "probe-" + attempt++, "still there?");
        } while (status != 409 && Duration.ofNanos(System.nanoTime() - left).compareTo(Duration.ofSeconds(15)) < 0);

        assertThat(status).as("the run ended").isEqualTo(409);
        assertThat(Duration.ofNanos(System.nanoTime() - left)).isLessThan(Duration.ofSeconds(15));
        assertThat(fake.requests())
                .as("the model is not asked again after the client left")
                .isEqualTo(1);
        // The run's place was given back: the user can start another.
        says("Back.");
        assertThat(say("t-back", BUCKET, "Hello again")).contains("Back.");
    }
}
