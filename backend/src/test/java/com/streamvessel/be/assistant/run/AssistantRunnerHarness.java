package com.streamvessel.be.assistant.run;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.AiServiceClients;
import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import com.streamvessel.be.assistant.aiservice.ModelAnswer;
import com.streamvessel.be.assistant.aiservice.RunAiService;
import com.streamvessel.be.assistant.aiservice.TestAiServiceProperties;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.permission.BucketPermissionService;
import com.streamvessel.be.assistant.run.ChangeInspector.ChangeFacts;
import com.streamvessel.be.assistant.run.ChangeInspector.Count;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.assistant.tool.AssistantTools;
import com.streamvessel.be.assistant.tool.ToolRun;
import com.streamvessel.be.repository.entity.User;
import java.net.URI;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The runner with a scripted model and its collaborators stubbed, shared by the runner's tests: the
 * model answers from {@link #script} in order, every tool succeeds, and every change counts one
 * object, until a test says otherwise.
 */
abstract class AssistantRunnerHarness {

    static final JsonMapper JSON = JsonMapper.builder().build();
    static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");
    static final String THREAD = "thread-1";

    final AiServiceClients clients = mock(AiServiceClients.class);
    final AssistantTools tools = mock(AssistantTools.class);
    final ChangeInspector inspector = mock(ChangeInspector.class);
    final ConfirmationCards cards = mock(ConfirmationCards.class);
    final AssistantThreads threads = new AssistantThreads();
    static final UUID AI_SERVICE = UUID.fromString("33333333-3333-3333-3333-333333333333");
    final BucketPermissionService permissions = mock(BucketPermissionService.class);
    final PublicBucketCheck publicBuckets = mock(PublicBucketCheck.class);
    final AssistantRunner runner = new AssistantRunner(
            threads, clients, tools, inspector, cards, permissions, publicBuckets, TestAiServiceProperties.defaults());
    final Deque<ModelAnswer> script = new ArrayDeque<>();
    final User user = new User();
    /** The AI service each run names. */
    UUID aiService = AI_SERVICE;
    /** Where {@link #aiService} sends. */
    URI aiServiceUrl = URI.create("https://x");
    /** The files the explorer shows as picked. */
    List<String> selectedKeys = List.of();

    @BeforeEach
    void setUpHarness() {
        user.setId(42L);
        when(clients.send(any(), any())).thenAnswer(call -> script.removeFirst());
        when(tools.run(any(), anyString(), any())).thenReturn(new ToolRun("{\"ok\":true}", false));
        when(cards.card(any(), any(), any(), any())).thenAnswer(call -> card(call.getArgument(1)));
        when(publicBuckets.exposure(any(), any(), any())).thenReturn(PublicBucketCheck.Exposure.PRIVATE);
        counts(new Count(1, null));
        mayRead(true);
    }

    /** Whether the assistant may read every bucket. */
    void mayRead(boolean allowed) {
        when(permissions.mayRead(any(), any(), any(), any())).thenReturn(allowed);
    }

    /** Whether versioning can undo every change. */
    void undoable(boolean undoable) {
        when(cards.undoable(any(), any())).thenReturn(undoable);
    }

    /** Every change counts as {@code count}, with nothing else known about it. */
    void counts(Count count) {
        when(inspector.inspect(any(), any())).thenReturn(new ChangeFacts(count, null, null));
    }

    /** A card for {@code classified}, its confirmation id "conf-" plus the call's id, offering Allow and Don't allow. */
    static ConfirmChangeArgs card(ClassifiedCall classified) {
        return ConfirmChangeArgs.builder()
                .confirmationId("conf-" + classified.call().id())
                .toolCallId(classified.call().id())
                .kind(ConfirmChangeArgs.CardKind.DELETE)
                .tone(ConfirmChangeArgs.CardTone.DANGER)
                .title(List.of(ConfirmChangeArgs.CardText.text("Card")))
                .choices(List.of(
                        new ConfirmChangeArgs.CardChoice(
                                "ALLOW", "Allow", ConfirmChangeArgs.ChoiceStyle.DANGER, "Allowed."),
                        new ConfirmChangeArgs.CardChoice(
                                "DENY", "Don't", ConfirmChangeArgs.ChoiceStyle.PLAIN, "Not done.")))
                .build();
    }

    /** The question each card was built from, in order. */
    List<CardQuestion> questionsAsked() {
        ArgumentCaptor<CardQuestion> asked = ArgumentCaptor.forClass(CardQuestion.class);
        verify(cards, atLeast(0)).card(any(), any(), asked.capture(), any());
        return asked.getAllValues();
    }

    void model(String text, ToolCall... calls) {
        script.addLast(new ModelAnswer(text, List.of(calls), "m", false));
    }

    /** A tool call on {@link #CONNECTION}; {@code arguments} is the rest of its JSON object. */
    static ToolCall call(String id, String name, String arguments) {
        return new ToolCall(id, name, JSON.readTree("{\"connectionId\":\"" + CONNECTION + "\"," + arguments + "}"));
    }

    List<AgUiEvent> say(String text) {
        return say(text, ActiveRun.detached(42L, THREAD));
    }

    List<AgUiEvent> say(String text, ActiveRun active) {
        return run(JSON.createObjectNode().put("id", "m1").put("role", "user").put("content", text), active);
    }

    List<AgUiEvent> answer(String toolCallId, String confirmationId, String decision) {
        return answer(toolCallId, confirmationId, decision, ActiveRun.detached(42L, THREAD));
    }

    List<AgUiEvent> answer(String toolCallId, String confirmationId, String decision, ActiveRun active) {
        return run(
                JSON.createObjectNode()
                        .put("id", "m2")
                        .put("role", "tool")
                        .put("toolCallId", toolCallId)
                        .put(
                                "content",
                                JSON.createObjectNode()
                                        .put("confirmationId", confirmationId)
                                        .put("decision", decision)
                                        .toString()),
                active);
    }

    private List<AgUiEvent> run(JsonNode message, ActiveRun active) {
        List<AgUiEvent> events = new ArrayList<>();
        RunAgentInput input = new RunAgentInput(
                THREAD,
                UUID.randomUUID().toString(),
                List.of(message),
                new RunAgentInput.ForwardedProps(
                        null, new RunAgentInput.ExplorerView(CONNECTION, "photos", "", selectedKeys)));
        runner.run(
                new RunRequest(
                        user,
                        new AssistantCaller(42L, false),
                        new RunAiService(
                                aiService,
                                "Work (Claude)",
                                "Anthropic",
                                new AiServiceEndpoint(AiServiceKind.ANTHROPIC, aiServiceUrl, "m", "k")),
                        input,
                        false),
                active,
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

    static List<String> types(List<AgUiEvent> events) {
        return events.stream().map(AgUiEvent::type).toList();
    }

    static boolean asked(List<AgUiEvent> events) {
        return events.stream()
                .anyMatch(event -> event instanceof AgUiEvent.ToolCallStart start
                        && start.toolCallName().equals(AssistantRunner.CONFIRM_TOOL));
    }

    static List<String> customNames(List<AgUiEvent> events) {
        return events.stream()
                .filter(AgUiEvent.Custom.class::isInstance)
                .map(event -> ((AgUiEvent.Custom) event).name())
                .toList();
    }

    /** The one TOOL_CALL_RESULT the chat got for {@code toolCallId}. */
    static String chatResult(List<AgUiEvent> events, String toolCallId) {
        List<String> results = events.stream()
                .filter(event -> event instanceof AgUiEvent.ToolCallResult result
                        && result.toolCallId().equals(toolCallId))
                .map(event -> ((AgUiEvent.ToolCallResult) event).content())
                .toList();
        if (results.size() != 1) {
            throw new AssertionError("Expected one result for " + toolCallId + ", got " + results);
        }
        return results.getFirst();
    }
}
