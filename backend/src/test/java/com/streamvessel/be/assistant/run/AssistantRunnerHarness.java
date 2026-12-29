package com.streamvessel.be.assistant.run;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.AiServiceClients;
import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import com.streamvessel.be.assistant.aiservice.ModelAnswer;
import com.streamvessel.be.assistant.aiservice.TestAiServiceProperties;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.consent.ConsentBudget;
import com.streamvessel.be.assistant.consent.ConsentService;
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
    final ConsentService consents = mock(ConsentService.class);
    final ConsentBudget budget = mock(ConsentBudget.class);
    final AssistantRunner runner = new AssistantRunner(
            threads, clients, tools, inspector, cards, consents, budget, TestAiServiceProperties.defaults());
    final Deque<ModelAnswer> script = new ArrayDeque<>();
    final User user = new User();

    @BeforeEach
    void setUpHarness() {
        user.setId(42L);
        when(clients.send(any(), any())).thenAnswer(call -> script.removeFirst());
        when(tools.run(any(), anyString(), any())).thenReturn(new ToolRun("{\"ok\":true}", false));
        when(cards.card(any(), any(), any())).thenAnswer(call -> card(call.getArgument(1)));
        counts(new Count(1, null));
        when(budget.trySpend(any(), anyLong())).thenReturn(true);
    }

    /** Every change counts as {@code count}, with nothing else known about it. */
    void counts(Count count) {
        when(inspector.inspect(any(), any())).thenReturn(new ChangeFacts(count, null, null));
    }

    /** A card for {@code classified}, its confirmation id "conf-" plus the call's id. */
    static ConfirmChangeArgs card(ClassifiedCall classified) {
        return cardBuilder(classified).build();
    }

    static ConfirmChangeArgs.ConfirmChangeArgsBuilder cardBuilder(ClassifiedCall classified) {
        return ConfirmChangeArgs.builder()
                .confirmationId("conf-" + classified.call().id())
                .toolCallId(classified.call().id())
                .action(classified.action())
                .connection(new ConfirmChangeArgs.ChangePlace(CONNECTION, "store", "photos"))
                .keys(List.of("a.txt"))
                .objects(1L)
                .versioning(ConfirmCardVersioning.NEVER_ON)
                .canStoreConsent(true)
                .canTurnOnVersioning(true);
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
                                "{\"confirmationId\":\"" + confirmationId + "\",\"decision\":\"" + decision + "\"}"),
                active);
    }

    private List<AgUiEvent> run(JsonNode message, ActiveRun active) {
        List<AgUiEvent> events = new ArrayList<>();
        RunAgentInput input = new RunAgentInput(
                THREAD,
                UUID.randomUUID().toString(),
                List.of(message),
                new RunAgentInput.ForwardedProps(
                        null, new RunAgentInput.ExplorerView(CONNECTION, "photos", "", List.of())));
        runner.run(
                new RunRequest(
                        user,
                        new AssistantCaller(42L, false),
                        new AiServiceEndpoint(AiServiceKind.ANTHROPIC, URI.create("https://x"), "m", "k"),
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
