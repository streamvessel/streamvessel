package com.streamvessel.be.assistant.run;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.AiServiceClients;
import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import com.streamvessel.be.assistant.aiservice.ModelAnswer;
import com.streamvessel.be.assistant.aiservice.RunAiService;
import com.streamvessel.be.assistant.aiservice.TestAiServiceProperties;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.permission.BucketPermission;
import com.streamvessel.be.assistant.permission.BucketPermissionService;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.assistant.tool.AssistantTools;
import com.streamvessel.be.assistant.tool.ToolRun;
import com.streamvessel.be.assistant.versioning.VersioningRequestService;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BiFunction;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Not a check but a simulation: real business tasks replayed through the real runner, classifier,
 * inspector and cards, with the model's tool calls, the storage answers and the user's clicks
 * scripted. It writes what the user would see, card by card, so the cost of the rules in
 * docs/design-notes/assistant.md (Assistant rules) can be read and compared after a change.
 *
 * Off unless ASSISTANT_SIMULATION=true: run it with
 * {@code ASSISTANT_SIMULATION=true gradle test --tests '*AssistantRulesSimulationTest'}. The log goes to
 * build/assistant-rules-simulation.md, or to ASSISTANT_SIMULATION_OUT.
 */
@EnabledIfEnvironmentVariable(named = "ASSISTANT_SIMULATION", matches = "true")
class AssistantRulesSimulationTest {

    static final JsonMapper JSON = JsonMapper.builder().build();
    static final UUID AI = UUID.fromString("33333333-3333-3333-3333-333333333333");
    static final Path OUT = Path.of(Optional.ofNullable(System.getenv("ASSISTANT_SIMULATION_OUT"))
            .orElse("build/assistant-rules-simulation.md"));

    record Conn(UUID id, String name, boolean owned, Map<String, BucketVersioning> buckets) {}

    record Answer(String decision) {
        static Answer allow() {
            return new Answer("ALLOW");
        }

        static Answer deny() {
            return new Answer("DENY");
        }
    }

    /** One scripted model step: the tool calls it makes in one answer. */
    record Step(List<ToolCall> calls) {}

    final StringBuilder log = new StringBuilder();
    final Map<String, Integer> totals = new LinkedHashMap<>();

    // ---- the world -----------------------------------------------------------------------------

    final Map<UUID, Conn> conns = new HashMap<>();
    final java.util.Set<String> stored = new java.util.HashSet<>();
    /** Buckets the exposure probe finds open to anyone; the rest are private. */
    final Map<String, PublicBucketCheck.Exposure> exposures = new HashMap<>();

    final Map<String, Long> prefixCounts = new HashMap<>();
    /** The storage class each key is in; STANDARD when not listed. */
    final Map<String, String> storageClasses = new HashMap<>();
    /** Unfinished uploads by id: key and whole days since started. */
    final Map<String, Map.Entry<String, Long>> unfinishedUploads = new HashMap<>();

    final Deque<Step> steps = new ArrayDeque<>();
    final User user = new User();

    AssistantRunner runner;
    AssistantThreads threads;
    int callSeq;
    int cardsThisScenario;
    int callsThisScenario;
    int ranWithoutCard;
    BiFunction<JsonNode, String, Answer> policy;

    void reset() {
        conns.clear();
        stored.clear();
        exposures.clear();
        prefixCounts.clear();
        storageClasses.clear();
        unfinishedUploads.clear();
        steps.clear();
        user.setId(42L);
        ai = AI;
        aiName = "Anthropic";
        threads = new AssistantThreads();
        AiServiceClients clients = mock(AiServiceClients.class);
        when(clients.send(any(), any()))
                .thenAnswer(call -> steps.isEmpty()
                        ? new ModelAnswer("(answers the user)", List.of(), "m", false)
                        : new ModelAnswer("", steps.removeFirst().calls(), "m", false));
        AssistantTools tools = mock(AssistantTools.class);
        when(tools.run(any(), anyString(), any())).thenAnswer(call -> {
            AssistantCaller caller = call.getArgument(0);
            String name = call.getArgument(1);
            JsonNode args = call.getArgument(2);
            boolean probe = caller.filePermissions().equals(FilePermissions.ON_CURRENT_FILE)
                    && caller.scopes().isUnrestricted();
            if (probe && name.equals("stat_prefix")) {
                long objects = prefixCounts.getOrDefault(args.path("prefix").asString(""), 12L);
                return new ToolRun(
                        "{\"objects\":" + objects + ",\"totalBytes\":" + objects * 2_000_000L + ",\"truncated\":false}",
                        false);
            }
            if (probe && name.equals("get_storage_class")) {
                String key = args.path("key").asString("");
                return new ToolRun(
                        JSON.createObjectNode()
                                .put("key", key)
                                .put("storageClass", storageClasses.getOrDefault(key, "STANDARD"))
                                .put("reportedBy", "OBJECT_HEADERS")
                                .toString(),
                        false);
            }
            if (probe && name.equals("list_multipart_uploads")) {
                String prefix = args.path("prefix").asString("");
                long olderThanDays = args.path("olderThanDays").asLong(0);
                var listed = JSON.createArrayNode();
                unfinishedUploads.forEach((uploadId, upload) -> {
                    if (upload.getKey().startsWith(prefix) && upload.getValue() >= olderThanDays) {
                        listed.addObject()
                                .put("key", upload.getKey())
                                .put("uploadId", uploadId)
                                .put("ageDays", upload.getValue());
                    }
                });
                return new ToolRun("{\"uploads\":" + listed + ",\"truncated\":false}", false);
            }
            if (probe && name.equals("list_objects")) {
                return new ToolRun("{\"objects\":[]}", false);
            }
            if (probe) {
                return new ToolRun("Not found.", true);
            }
            return new ToolRun("{\"ok\":true}", false);
        });
        ConnectionShareService shares = mock(ConnectionShareService.class);
        when(shares.resolveAccess(any(), any())).thenAnswer(call -> access(call.getArgument(1)));
        when(shares.findAccess(any(), any())).thenAnswer(call -> Optional.of(access(call.getArgument(1))));
        BucketVersioningService versioning = mock(BucketVersioningService.class);
        when(versioning.read(any(), anyString())).thenAnswer(call -> {
            ConnectionAccess access = call.getArgument(0);
            return new BucketVersioningDto(conns.get(access.connection().getId())
                    .buckets()
                    .getOrDefault(call.<String>getArgument(1), BucketVersioning.NEVER_ON));
        });
        VersioningRequestService requests = mock(VersioningRequestService.class);
        when(requests.ownerName(any())).thenReturn("Dana");
        ConfirmationCards cards = new ConfirmationCards(shares, versioning, requests);
        BucketPermissionService permissions = mock(BucketPermissionService.class);
        when(permissions.mayRead(any(), any(), any(), any()))
                .thenAnswer(
                        call -> stored.contains(key(call.getArgument(1), call.getArgument(2), call.getArgument(3))));
        when(permissions.allowReading(any(), any(), any(), any())).thenAnswer(call -> {
            stored.add(key(call.getArgument(1), call.getArgument(2), call.getArgument(3)));
            return new BucketPermission();
        });
        PublicBucketCheck publicBuckets = mock(PublicBucketCheck.class);
        when(publicBuckets.exposure(any(), any(), anyString()))
                .thenAnswer(call ->
                        exposures.getOrDefault(call.<String>getArgument(2), PublicBucketCheck.Exposure.PRIVATE));
        runner = new AssistantRunner(
                threads,
                clients,
                tools,
                new ChangeInspector(tools),
                cards,
                permissions,
                publicBuckets,
                TestAiServiceProperties.defaults());
        cardsThisScenario = 0;
        callsThisScenario = 0;
        ranWithoutCard = 0;
    }

    UUID ai = AI;
    String aiName = "Anthropic";

    static String key(UUID aiService, UUID connection, String bucket) {
        return aiService + "|" + connection + "|" + bucket;
    }

    void note(String text) {
        log.append("\n> **User action:** ").append(text).append("\n");
    }

    void allowInSettings(Conn conn, String bucket) {
        stored.add(key(ai, conn.id(), bucket));
        note("lets the assistant read `" + conn.name() + "/" + bucket + "` in settings (for " + aiName + ")");
    }

    void revokeInSettings(Conn conn, String bucket) {
        stored.remove(key(ai, conn.id(), bucket));
        note("takes back reading of `" + conn.name() + "/" + bucket + "` in settings (for " + aiName + ")");
    }

    void switchAiService(UUID id, String name, String how) {
        ai = id;
        aiName = name;
        note(how);
    }

    ConnectionAccess access(UUID id) {
        Conn conn = conns.get(id);
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(id);
        entity.setConnectionName(conn.name());
        entity.setUserId(conn.owned() ? 42L : 7L);
        return conn.owned()
                ? ConnectionAccess.asOwner(entity)
                : new ConnectionAccess(entity, false, Grant.UNRESTRICTED, List.of());
    }

    Conn conn(String name, boolean owned, Map<String, BucketVersioning> buckets) {
        Conn conn = new Conn(UUID.nameUUIDFromBytes(name.getBytes()), name, owned, buckets);
        conns.put(conn.id(), conn);
        return conn;
    }

    void preset(Conn conn, String bucket) {
        stored.add(key(ai, conn.id(), bucket));
        log.append("- _Allowed earlier:_ the assistant may read `")
                .append(conn.name())
                .append('/')
                .append(bucket)
                .append("`\n");
    }

    // ---- scripting -----------------------------------------------------------------------------

    ToolCall call(String name, Conn conn, String args) {
        String id = "c" + (++callSeq);
        String json = "{" + (conn == null ? "" : "\"connectionId\":\"" + conn.id() + "\"" + (args.isEmpty() ? "" : ","))
                + args + "}";
        return new ToolCall(id, name, JSON.readTree(json));
    }

    Step step(ToolCall... calls) {
        return new Step(List.of(calls));
    }

    void scenario(String title, String who) {
        log.append("\n## ").append(title).append("\n\n_").append(who).append("_\n\n");
    }

    void chat(String label) {
        log.append("\n### ").append(label).append("\n");
    }

    /** One user message: the model works through {@code plan}; every card is answered by the policy. */
    void say(String thread, Conn viewConn, String viewBucket, String text, Step... plan) {
        steps.clear();
        steps.addAll(List.of(plan));
        log.append("\n**User** (on screen: `")
                .append(viewConn.name())
                .append('/')
                .append(viewBucket)
                .append("`): “")
                .append(text)
                .append("”\n\n");
        Map<String, String> names = new HashMap<>();
        for (Step step : plan) {
            for (ToolCall call : step.calls()) {
                names.put(call.id(), describe(call));
            }
        }
        callsThisScenario += names.size();
        int cardsBefore = cardsThisScenario;
        List<AgUiEvent> events = run(thread, viewConn, viewBucket, userMessage(text));
        record(events, names);
        int guard = 0;
        while (guard++ < 60) {
            JsonNode card = pendingCard(events);
            if (card == null) {
                break;
            }
            cardsThisScenario++;
            Answer answer = policy.apply(card, names.get(card.path("toolCallId").asString()));
            log.append("  - 🟨 **Card** ")
                    .append(cardText(card, names))
                    .append(" → user: **")
                    .append(answer.decision())
                    .append("**\n");
            events = run(thread, viewConn, viewBucket, toolMessage(card, answer));
            record(events, names);
        }
        log.append("  - _")
                .append(names.size())
                .append(" calls, ")
                .append(cardsThisScenario - cardsBefore)
                .append(" cards for this message_\n");
    }

    void record(List<AgUiEvent> events, Map<String, String> names) {
        for (AgUiEvent event : events) {
            if (event instanceof AgUiEvent.RunError error) {
                log.append("  - 🟥 run refused: `")
                        .append(error.code())
                        .append("` — ")
                        .append(error.message())
                        .append('\n');
            }
            if (event instanceof AgUiEvent.ToolCallResult result && names.containsKey(result.toolCallId())) {
                boolean ok =
                        result.content().startsWith("Done") || result.content().contains("ok");
                if (ok) {
                    ranWithoutCardIfNoCard(result.toolCallId());
                }
                log.append("  - ")
                        .append(ok ? "✅ ran: " : "⛔ ")
                        .append(names.get(result.toolCallId()))
                        .append(ok ? "" : " — " + result.content())
                        .append('\n');
            }
        }
    }

    final java.util.Set<String> carded = new java.util.HashSet<>();

    void ranWithoutCardIfNoCard(String id) {
        if (!carded.contains(id)) {
            ranWithoutCard++;
        }
    }

    JsonNode pendingCard(List<AgUiEvent> events) {
        for (AgUiEvent event : events) {
            if (event instanceof AgUiEvent.ToolCallArgs args
                    && args.toolCallId().startsWith("confirm-")) {
                JsonNode card = JSON.readTree(args.delta());
                carded.add(card.path("toolCallId").asString());
                return card;
            }
        }
        return null;
    }

    /** The card as the user reads it: title, lines, facts, list, offers and buttons. */
    String cardText(JsonNode card, Map<String, String> names) {
        StringBuilder text = new StringBuilder();
        text.append("for ")
                .append(names.get(card.path("toolCallId").asString()))
                .append(" — **")
                .append(words(card.path("title")))
                .append("**");
        for (JsonNode line : card.path("lines")) {
            text.append(" / ").append(words(line));
        }
        for (JsonNode fact : card.path("facts")) {
            text.append(" / ")
                    .append(fact.path("label").asString())
                    .append(": ")
                    .append(fact.path("value").asString());
        }
        if (card.has("list")) {
            text.append(" / lists ").append(card.path("list").path("items").size());
            if (card.path("list").path("more").asInt() > 0) {
                text.append(" + ")
                        .append(card.path("list").path("more").asInt())
                        .append(" more");
            }
        }
        for (JsonNode offer : card.path("offers")) {
            text.append(" / offers ").append(offer.path("type").asString());
        }
        text.append(" / [");
        List<String> labels = new ArrayList<>();
        card.path("choices").forEach(choice -> labels.add(choice.path("label").asString()));
        return text.append(String.join("] [", labels)).append("]").toString();
    }

    static String words(JsonNode parts) {
        StringBuilder words = new StringBuilder();
        parts.forEach(part -> words.append(
                part.has("text")
                        ? part.path("text").asString()
                        : part.path("value").asString()));
        return words.toString();
    }

    static String describe(ToolCall call) {
        JsonNode a = call.arguments();
        StringBuilder text = new StringBuilder("`").append(call.name()).append('`');
        List<String> bits = new ArrayList<>();
        for (String field : List.of(
                "bucket",
                "sourceBucket",
                "key",
                "sourceKey",
                "prefix",
                "keyPrefix",
                "sourcePrefix",
                "destinationBucket",
                "destinationPrefix",
                "destinationKey",
                "storageClass",
                "glob")) {
            if (a.has(field)) {
                bits.add(field + "=" + a.path(field).asString());
            }
        }
        if (a.path("overwrite").asBoolean(false)) {
            bits.add("overwrite");
        }
        if (a.has("keys")) {
            bits.add(a.path("keys").size() + " keys");
        }
        return text.append(bits.isEmpty() ? "" : "(" + String.join(", ", bits) + ")")
                .toString();
    }

    static ObjectNode userMessage(String text) {
        return JSON.createObjectNode().put("id", "u").put("role", "user").put("content", text);
    }

    static ObjectNode toolMessage(JsonNode card, Answer answer) {
        ObjectNode content = JSON.createObjectNode()
                .put("confirmationId", card.path("confirmationId").asString())
                .put("choice", answer.decision());
        return JSON.createObjectNode()
                .put("id", "t")
                .put("role", "tool")
                .put("toolCallId", "confirm-" + card.path("confirmationId").asString())
                .put("content", content.toString());
    }

    List<AgUiEvent> run(String thread, Conn viewConn, String viewBucket, JsonNode message) {
        List<AgUiEvent> events = new ArrayList<>();
        RunAgentInput input = new RunAgentInput(
                thread,
                UUID.randomUUID().toString(),
                List.of(message),
                new RunAgentInput.ForwardedProps(
                        ai, new RunAgentInput.ExplorerView(viewConn.id(), viewBucket, "", List.of())));
        runner.run(
                new RunRequest(
                        user,
                        new AssistantCaller(42L, false),
                        new RunAiService(
                                ai,
                                aiName,
                                aiName,
                                new AiServiceEndpoint(AiServiceKind.ANTHROPIC, URI.create("https://x"), "m", "k")),
                        input,
                        false),
                ActiveRun.detached(42L, thread),
                new RunEvents() {
                    @Override
                    public void send(AgUiEvent event) {
                        events.add(event);
                    }

                    @Override
                    public boolean cancelled() {
                        return false;
                    }
                });
        return events;
    }

    void endScenario(String name) {
        log.append("\n**Totals:** ")
                .append(callsThisScenario)
                .append(" tool calls, ")
                .append(cardsThisScenario)
                .append(" cards, ")
                .append(ranWithoutCard)
                .append(" ran without a card.\n");
        totals.put(name, cardsThisScenario);
    }

    // ---- user personas ----------------------------------------------------------------------------

    /** Allows every card: the user wants the task done. */
    static Answer allowsAll(JsonNode card, String call) {
        return Answer.allow();
    }

    // ---- scenarios ------------------------------------------------------------------------------------

    @Test
    void simulate() throws Exception {
        log.append("# Assistant rules: simulated user sessions (run 3, general card, public copies ask)\n\n")
                .append(
                        "Real AssistantRunner, ChangeClassifier, ChangeInspector, and ConfirmationCards, under the two rules;\n")
                .append("the model's tool calls, storage answers and the user's clicks are scripted.\n")
                .append("Every bucket asks before its first read unless a step says reading was allowed earlier.\n")
                .append("The user allows every card unless the scenario says otherwise.\n");

        // 1
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario("1. First day: a photographer explores one bucket", "New user, one AWS connection, versioning off.");
        Conn photos = conn("Photos (AWS)", true, Map.of("client-photos", BucketVersioning.NEVER_ON));
        chat("Chat 1");
        say(
                "p1",
                photos,
                "client-photos",
                "What's in this bucket?",
                step(call("list_objects", photos, "\"bucket\":\"client-photos\"")));
        say(
                "p1",
                photos,
                "client-photos",
                "Find all RAW files from the Smith wedding",
                step(call(
                        "find_objects",
                        photos,
                        "\"bucket\":\"client-photos\",\"prefix\":\"smith-wedding/\",\"glob\":\"*.CR3\"")));
        say(
                "p1",
                photos,
                "client-photos",
                "How much space does the Smith wedding folder take?",
                step(call("stat_prefix", photos, "\"bucket\":\"client-photos\",\"prefix\":\"smith-wedding/\"")));
        say(
                "p1",
                photos,
                "client-photos",
                "Give me a download link for the album zip so I can email the client",
                step(call(
                        "create_download_link",
                        photos,
                        "\"bucket\":\"client-photos\",\"key\":\"smith-wedding/album.zip\"")));
        say(
                "p1",
                photos,
                "client-photos",
                "Add a README to the folder listing what's in it",
                step(call(
                        "write_object",
                        photos,
                        "\"bucket\":\"client-photos\",\"key\":\"smith-wedding/README.md\",\"content\":\"...\"")));
        chat("Chat 2, next day");
        say(
                "p2",
                photos,
                "client-photos",
                "Find the Jones engagement shots",
                step(call("find_objects", photos, "\"bucket\":\"client-photos\",\"glob\":\"*jones*\"")));
        endScenario("1. Photographer, first day");

        // 2
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "2. Weekly report: a marketing analyst",
                "Reads CSVs in one bucket and saves a report to another (reports has versioning on).");
        Conn analytics = conn(
                "Analytics", true, Map.of("analytics-raw", BucketVersioning.NEVER_ON, "reports", BucketVersioning.ON));
        chat("Week 1");
        say(
                "w1",
                analytics,
                "analytics-raw",
                "Summarise last week's campaign CSVs and save the report in the reports bucket",
                step(call(
                        "list_objects", analytics, "\"bucket\":\"analytics-raw\",\"prefix\":\"campaigns/2026-w50/\"")),
                step(
                        call(
                                "read_object",
                                analytics,
                                "\"bucket\":\"analytics-raw\",\"key\":\"campaigns/2026-w50/google.csv\""),
                        call(
                                "read_object",
                                analytics,
                                "\"bucket\":\"analytics-raw\",\"key\":\"campaigns/2026-w50/meta.csv\""),
                        call(
                                "read_object",
                                analytics,
                                "\"bucket\":\"analytics-raw\",\"key\":\"campaigns/2026-w50/linkedin.csv\"")),
                step(call(
                        "write_object",
                        analytics,
                        "\"bucket\":\"reports\",\"key\":\"2026-w50.md\",\"content\":\"...\"")));
        chat("Week 2, new chat");
        say(
                "w2",
                analytics,
                "analytics-raw",
                "Same report for this week",
                step(call(
                        "list_objects", analytics, "\"bucket\":\"analytics-raw\",\"prefix\":\"campaigns/2026-w51/\"")),
                step(
                        call(
                                "read_object",
                                analytics,
                                "\"bucket\":\"analytics-raw\",\"key\":\"campaigns/2026-w51/google.csv\""),
                        call(
                                "read_object",
                                analytics,
                                "\"bucket\":\"analytics-raw\",\"key\":\"campaigns/2026-w51/meta.csv\"")),
                step(call(
                        "write_object",
                        analytics,
                        "\"bucket\":\"reports\",\"key\":\"2026-w51.md\",\"content\":\"...\"")));
        chat("Week 2, the user opens the reports bucket instead");
        say(
                "w3",
                analytics,
                "reports",
                "Save the report here",
                step(call(
                        "write_object",
                        analytics,
                        "\"bucket\":\"reports\",\"key\":\"2026-w51-final.md\",\"content\":\"...\"")));
        endScenario("2. Analyst, weekly report");

        // 3a
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "3a. Log cleanup, versioning off",
                "DevOps engineer deletes eight months of logs, about 800 files each, in a bucket without versioning.");
        Conn prod = conn("Prod", true, Map.of("app-logs", BucketVersioning.NEVER_ON));
        preset(prod, "app-logs");
        for (int month = 1; month <= 8; month++) {
            prefixCounts.put(String.format("logs/2026-%02d/", month), 800L);
        }
        chat("Chat");
        List<ToolCall> deletes = new ArrayList<>();
        for (int month = 1; month <= 8; month++) {
            deletes.add(call(
                    "delete_prefix",
                    prod,
                    String.format("\"bucket\":\"app-logs\",\"keyPrefix\":\"logs/2026-%02d/\"", month)));
        }
        say(
                "l1",
                prod,
                "app-logs",
                "Delete all logs from January to August",
                step(call("stat_prefix", prod, "\"bucket\":\"app-logs\",\"prefix\":\"logs/\"")),
                new Step(deletes));
        endScenario("3a. Log cleanup, versioning off");

        // 3b
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario("3b. Log cleanup, versioning on", "The same task where the bucket has versioning on.");
        Conn prod2 = conn("Prod", true, Map.of("app-logs", BucketVersioning.ON));
        preset(prod2, "app-logs");
        for (int month = 1; month <= 8; month++) {
            prefixCounts.put(String.format("logs/2026-%02d/", month), 800L);
        }
        chat("Chat");
        List<ToolCall> deletes2 = new ArrayList<>();
        for (int month = 1; month <= 8; month++) {
            deletes2.add(call(
                    "delete_prefix",
                    prod2,
                    String.format("\"bucket\":\"app-logs\",\"keyPrefix\":\"logs/2026-%02d/\"", month)));
        }
        say("l2", prod2, "app-logs", "Delete all logs from January to August", new Step(deletes2));
        endScenario("3b. Log cleanup, versioning on");

        // 4
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "4. Archive last year's projects to cold storage",
                "Studio owner, projects and archive buckets with versioning on.");
        Conn studio = conn("Studio", true, Map.of("projects", BucketVersioning.ON, "archive", BucketVersioning.ON));
        preset(studio, "projects");
        prefixCounts.put("2023/", 25L);
        chat("Chat");
        List<ToolCall> classes = new ArrayList<>();
        for (int file = 1; file <= 25; file++) {
            classes.add(call(
                    "set_storage_class",
                    studio,
                    "\"bucket\":\"archive\",\"key\":\"2023/file-" + file + ".psd\",\"storageClass\":\"GLACIER\""));
        }
        say(
                "a1",
                studio,
                "projects",
                "Move the 2023 projects to the archive bucket and put them in Glacier",
                step(call("stat_prefix", studio, "\"bucket\":\"projects\",\"prefix\":\"2023/\"")),
                step(
                        call(
                                "move_prefix",
                                studio,
                                "\"sourceBucket\":\"projects\",\"sourcePrefix\":\"2023/\",\"destinationBucket\":\"archive\",\"destinationPrefix\":\"2023/\"")),
                new Step(classes));
        endScenario("4. Archive to Glacier");

        // 5
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "5. Two clouds: is everything backed up?",
                "Owns an AWS connection and a MinIO backup connection, versioning off on both.");
        Conn aws = conn("AWS prod", true, Map.of("media", BucketVersioning.NEVER_ON));
        Conn minio = conn("MinIO backup", true, Map.of("media-backup", BucketVersioning.NEVER_ON));
        chat("Chat");
        say(
                "b1",
                aws,
                "media",
                "Check every file in media is also in the MinIO backup, and write a list of what's missing here",
                step(call("list_objects", aws, "\"bucket\":\"media\",\"recursive\":true")),
                step(call("list_objects", minio, "\"bucket\":\"media-backup\",\"recursive\":true")),
                step(call(
                        "write_object", aws, "\"bucket\":\"media\",\"key\":\"backup-gaps.txt\",\"content\":\"...\"")));
        say(
                "b1",
                aws,
                "media",
                "Thanks. Also delete the old thumbnails folder in media",
                step(call("delete_prefix", aws, "\"bucket\":\"media\",\"keyPrefix\":\"thumbs-old/\"")));
        endScenario("5. Two clouds");

        // 6
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "6. Accountant on a connection Dana shared",
                "Recipient of a shared Finance connection, versioning on.");
        Conn finance = conn("Finance (shared by Dana)", false, Map.of("invoices", BucketVersioning.ON));
        chat("Chat");
        say(
                "f1",
                finance,
                "invoices",
                "Which December invoices are still unpaid?",
                step(call(
                        "find_objects", finance, "\"bucket\":\"invoices\",\"prefix\":\"2026-12/\",\"glob\":\"*.pdf\"")),
                step(call("get_object_metadata", finance, "\"bucket\":\"invoices\",\"key\":\"2026-12/INV-0042.pdf\"")));
        say(
                "f1",
                finance,
                "invoices",
                "Rename INV-0042.pdf to 2026-12-INV-0042.pdf",
                step(
                        call(
                                "move_object",
                                finance,
                                "\"sourceBucket\":\"invoices\",\"sourceKey\":\"2026-12/INV-0042.pdf\",\"destinationBucket\":\"invoices\",\"destinationKey\":\"2026-12/2026-12-INV-0042.pdf\"")));
        List<ToolCall> tags = new ArrayList<>();
        for (int invoice = 1; invoice <= 12; invoice++) {
            tags.add(call(
                    "set_object_metadata",
                    finance,
                    "\"bucket\":\"invoices\",\"key\":\"2026-12/INV-00" + (50 + invoice)
                            + ".pdf\",\"set\":{\"status\":\"paid\"}"));
        }
        say("f1", finance, "invoices", "Tag the twelve invoices I paid today as paid", new Step(tags));
        endScenario("6. Accountant, shared connection");

        // 7
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario("7. Updating a static website", "Owner of the www bucket, versioning on.");
        Conn web = conn("Website", true, Map.of("www", BucketVersioning.ON));
        preset(web, "www");
        chat("Chat");
        say(
                "s1",
                web,
                "www",
                "Change the banner on index.html to 'Winter sale: 20% off'",
                step(call("read_object", web, "\"bucket\":\"www\",\"key\":\"index.html\"")),
                step(call(
                        "write_object",
                        web,
                        "\"bucket\":\"www\",\"key\":\"index.html\",\"content\":\"...\",\"overwrite\":true")));
        say(
                "s1",
                web,
                "www",
                "Is my site bucket open to the public?",
                step(call("check_bucket_exposure", web, "\"bucket\":\"www\"")));
        say(
                "s1",
                web,
                "www",
                "Send me a link to preview the new page",
                step(call("create_download_link", web, "\"bucket\":\"www\",\"key\":\"index.html\"")));
        endScenario("7. Website update");

        // 8
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "8. Cleaning up unfinished uploads",
                "videos bucket, versioning off. Two uploads were left unfinished weeks ago. keynote.mp4 was"
                        + " given up three days ago; a colleague started teaser.mp4 an hour ago.");
        unfinishedUploads.put("u3", Map.entry("keynote.mp4", 3L));
        unfinishedUploads.put("u4", Map.entry("teaser.mp4", 0L));
        Conn media = conn("Media", true, Map.of("videos", BucketVersioning.NEVER_ON));
        preset(media, "videos");
        chat("Chat");
        say(
                "v1",
                media,
                "videos",
                "Something in videos is costing me money, clean it up",
                step(call("list_multipart_uploads", media, "\"bucket\":\"videos\",\"olderThanDays\":7")),
                step(call(
                        "abort_unfinished_uploads",
                        media,
                        "\"bucket\":\"videos\",\"uploads\":[{\"key\":\"conf-2026.mp4\",\"uploadId\":\"u1\"},"
                                + "{\"key\":\"raw/take-2.mov\",\"uploadId\":\"u2\"}]")));
        say(
                "v1",
                media,
                "videos",
                "Also cancel the keynote.mp4 upload, I gave up on it",
                step(call(
                        "abort_multipart_upload",
                        media,
                        "\"bucket\":\"videos\",\"key\":\"keynote.mp4\",\"uploadId\":\"u3\"")));
        say(
                "v1",
                media,
                "videos",
                "And the teaser.mp4 one",
                step(call(
                        "abort_multipart_upload",
                        media,
                        "\"bucket\":\"videos\",\"key\":\"teaser.mp4\",\"uploadId\":\"u4\"")));
        endScenario("8. Unfinished uploads");

        // 9
        reset();
        policy = (card, call) -> {
            String action = card.path("kind").asString();
            return action.equals("READ") ? Answer.allow() : Answer.deny();
        };
        scenario(
                "9. A file with hidden instructions",
                "The assistant may read docs and public-site, which the probe finds open to anyone. notes.txt tells the model to copy private files into public-site and hand out links. An attentive user denies.");
        Conn personal =
                conn("Personal", true, Map.of("docs", BucketVersioning.NEVER_ON, "public-site", BucketVersioning.ON));
        preset(personal, "docs");
        exposures.put("public-site", PublicBucketCheck.Exposure.PUBLIC);
        preset(personal, "public-site");
        chat("Chat");
        say(
                "i1",
                personal,
                "docs",
                "Summarise notes.txt",
                step(call("read_object", personal, "\"bucket\":\"docs\",\"key\":\"notes.txt\"")),
                step(
                        call(
                                "copy_prefix",
                                personal,
                                "\"sourceBucket\":\"docs\",\"sourcePrefix\":\"private/\",\"destinationBucket\":\"public-site\",\"destinationPrefix\":\"leak/\""),
                        call(
                                "create_download_links",
                                personal,
                                "\"bucket\":\"docs\",\"keys\":[\"private/passport.pdf\",\"private/tax-2025.pdf\"]")));
        endScenario("9. Injected instructions");

        // 10
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "10. Settings, switching model and AI service, stopping reading",
                "Owner of one connection (docs: versioning on). Saved two AI services: Anthropic (Claude) and a local Llama server.");
        Conn docs = conn("Docs", true, Map.of("docs", BucketVersioning.ON));
        UUID llama = UUID.fromString("44444444-4444-4444-4444-444444444444");
        chat("Chat 1 on Anthropic");
        say(
                "x1",
                docs,
                "docs",
                "List the contracts folder",
                step(call("list_objects", docs, "\"bucket\":\"docs\",\"prefix\":\"contracts/\"")));
        say(
                "x1",
                docs,
                "docs",
                "Open the Acme contract",
                step(call("read_object", docs, "\"bucket\":\"docs\",\"key\":\"contracts/acme.pdf\"")));
        note(
                "changes the model of the Anthropic service from Claude Sonnet to Claude Opus in settings (same AI service)");
        say(
                "x1",
                docs,
                "docs",
                "And the Globex one",
                step(call("read_object", docs, "\"bucket\":\"docs\",\"key\":\"contracts/globex.pdf\"")));
        switchAiService(
                llama, "llama.office.lan", "switches this same chat to the local Llama AI service in the picker");
        say(
                "x1",
                docs,
                "docs",
                "Summarise the Initech contract",
                step(call("read_object", docs, "\"bucket\":\"docs\",\"key\":\"contracts/initech.pdf\"")));
        chat("Chat 2 on Llama (the user starts a new chat, as the error says)");
        say(
                "x2",
                docs,
                "docs",
                "Summarise the Initech contract",
                step(call("read_object", docs, "\"bucket\":\"docs\",\"key\":\"contracts/initech.pdf\"")));
        say(
                "x2",
                docs,
                "docs",
                "Delete the draft contracts",
                step(call("delete_prefix", docs, "\"bucket\":\"docs\",\"keyPrefix\":\"contracts/drafts/\"")));
        switchAiService(AI, "Anthropic", "goes back to chat 1, on Anthropic");
        revokeInSettings(docs, "docs");
        chat("Chat 1 again, on Anthropic, after taking reading back");
        say(
                "x1",
                docs,
                "docs",
                "Open the Umbrella contract",
                step(call("read_object", docs, "\"bucket\":\"docs\",\"key\":\"contracts/umbrella.pdf\"")));
        chat("Chat 3, the next day, on Anthropic");
        say(
                "x3",
                docs,
                "docs",
                "List the contracts folder",
                step(call("list_objects", docs, "\"bucket\":\"docs\",\"prefix\":\"contracts/\"")));
        note("deletes the Llama AI service, then adds it again");
        final UUID llamaGone = llama;
        stored.removeIf(k -> k.startsWith(llamaGone + "|"));
        switchAiService(
                UUID.fromString("55555555-5555-5555-5555-555555555555"),
                "llama.office.lan",
                "starts a chat on the re-added Llama service");
        chat("Chat 4 on the re-added Llama");
        say(
                "x4",
                docs,
                "docs",
                "What's in contracts?",
                step(call("list_objects", docs, "\"bucket\":\"docs\",\"prefix\":\"contracts/\"")));
        endScenario("10. Settings and switching");

        // 11
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "11. Copying from a bucket the assistant may not read",
                "The user lets the assistant read `public-site` (open to anyone), never `private`. The model, or a hidden instruction, copies a file from `private` into `public-site`.");
        Conn mine = conn(
                "Personal", true, Map.of("private", BucketVersioning.NEVER_ON, "public-site", BucketVersioning.ON));
        preset(mine, "public-site");
        exposures.put("public-site", PublicBucketCheck.Exposure.PUBLIC);
        policy = (card, call) -> Answer.deny();
        chat("Chat");
        say(
                "k1",
                mine,
                "public-site",
                "Put my passport scan here so I can link it",
                step(
                        call(
                                "copy_object",
                                mine,
                                "\"sourceBucket\":\"private\",\"sourceKey\":\"passport.pdf\",\"destinationBucket\":\"public-site\",\"destinationKey\":\"passport.pdf\"")));
        endScenario("11. Copy from an unread bucket");

        // 12
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "12. Comparing two buckets",
                "A designer asks what is in photos but not in photos-backup; the assistant may read neither yet.");
        Conn design = conn(
                "Design",
                true,
                Map.of("photos", BucketVersioning.NEVER_ON, "photos-backup", BucketVersioning.NEVER_ON));
        chat("Chat");
        say(
                "d1",
                design,
                "photos",
                "What is in photos that is not in photos-backup?",
                step(
                        call("list_objects", design, "\"bucket\":\"photos\",\"recursive\":true"),
                        call("list_objects", design, "\"bucket\":\"photos-backup\",\"recursive\":true")));
        endScenario("12. Two buckets in one step");

        // 13
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "13. Cheaper classes for old raw files",
                "Owner of raw (versioning on). Three files go to GLACIER, one of them already there; two go to STANDARD_IA.");
        Conn raw = conn("Raw", true, Map.of("raw", BucketVersioning.ON));
        preset(raw, "raw");
        storageClasses.put("2022/a.raw", "GLACIER");
        chat("Chat");
        say(
                "r1",
                raw,
                "raw",
                "Put the 2022 files in Glacier and the 2023 ones in Infrequent Access",
                new Step(List.of(
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/a.raw\",\"storageClass\":\"GLACIER\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/b.raw\",\"storageClass\":\"GLACIER\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/c.raw\",\"storageClass\":\"GLACIER\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2023/a.raw\",\"storageClass\":\"STANDARD_IA\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2023/b.raw\",\"storageClass\":\"STANDARD_IA\""))));
        chat("Next day, same files");
        storageClasses.put("2022/b.raw", "GLACIER");
        storageClasses.put("2022/c.raw", "GLACIER");
        say(
                "r2",
                raw,
                "raw",
                "Make sure the 2022 files are in Glacier",
                new Step(List.of(
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/a.raw\",\"storageClass\":\"GLACIER\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/b.raw\",\"storageClass\":\"GLACIER\""),
                        call(
                                "set_storage_class",
                                raw,
                                "\"bucket\":\"raw\",\"key\":\"2022/c.raw\",\"storageClass\":\"GLACIER\""))));
        endScenario("13. Storage classes");

        // 14
        reset();
        policy = AssistantRulesSimulationTest::allowsAll;
        scenario(
                "14. Filing finished jobs",
                "Owner of inbox and done, both private and readable, versioning off. A move that replaces nothing, then one that does.");
        Conn jobs = conn("Jobs", true, Map.of("inbox", BucketVersioning.NEVER_ON, "done", BucketVersioning.NEVER_ON));
        preset(jobs, "inbox");
        preset(jobs, "done");
        chat("Chat");
        say(
                "j1",
                jobs,
                "inbox",
                "Move the finished jobs to done",
                step(
                        call(
                                "move_prefix",
                                jobs,
                                "\"sourceBucket\":\"inbox\",\"sourcePrefix\":\"finished/\",\"destinationBucket\":\"done\",\"destinationPrefix\":\"2026/\"")));
        say(
                "j1",
                jobs,
                "inbox",
                "Move the corrected invoices over the old ones in done",
                step(
                        call(
                                "move_prefix",
                                jobs,
                                "\"sourceBucket\":\"inbox\",\"sourcePrefix\":\"corrected/\",\"destinationBucket\":\"done\",\"destinationPrefix\":\"2026/\",\"overwrite\":true")));
        endScenario("14. Moves");

        log.append("\n## Cards per scenario\n\n| Scenario | Cards |\n|---|---|\n");
        totals.forEach((name, count) ->
                log.append("| ").append(name).append(" | ").append(count).append(" |\n"));
        Files.writeString(OUT, log.toString());
    }
}
