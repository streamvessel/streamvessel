package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** What a run's input must hold before its stream starts; each refusal is a 400. */
class RunInputLimitsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.randomUUID();

    private static JsonNode userMessage(String content) {
        return JSON.createObjectNode().put("id", "m").put("role", "user").put("content", content);
    }

    private static RunAgentInput input(
            String threadId, List<JsonNode> messages, String bucket, String prefix, List<String> selectedKeys) {
        return new RunAgentInput(
                threadId,
                "run",
                messages,
                new RunAgentInput.ForwardedProps(
                        null, new RunAgentInput.ExplorerView(CONNECTION, bucket, prefix, selectedKeys)));
    }

    private static RunAgentInput valid() {
        return input("t", List.of(userMessage("Hi")), "photos", "", List.of());
    }

    private static void refused(RunAgentInput input) {
        assertThatThrownBy(() -> RunInputLimits.require(input))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> org.assertj.core.api.Assertions.assertThat(
                                        e.getStatusCode().value())
                                .isEqualTo(400));
    }

    @Test
    void aWellFormedInputPasses() {
        assertThatCode(() -> RunInputLimits.require(valid())).doesNotThrowAnyException();
    }

    @Test
    void everyRequiredPartIsRequired() {
        refused(input(" ", List.of(userMessage("Hi")), "photos", "", List.of()));
        refused(input("t", List.of(), "photos", "", List.of()));
        refused(new RunAgentInput("t", "run", List.of(userMessage("Hi")), null));
    }

    @Test
    void eachCapIsHeld() {
        refused(input(
                "x".repeat(RunInputLimits.MAX_THREAD_ID_CHARS + 1), List.of(userMessage("Hi")), "p", "", List.of()));
        refused(input(
                "t", Collections.nCopies(RunInputLimits.MAX_MESSAGES + 1, userMessage("Hi")), "p", "", List.of()));
        refused(input("t", List.of(userMessage("Hi")), "b".repeat(RunInputLimits.MAX_BUCKET_CHARS + 1), "", List.of()));
        refused(input("t", List.of(userMessage("Hi")), "p", "k".repeat(RunInputLimits.MAX_KEY_CHARS + 1), List.of()));
        refused(input(
                "t",
                List.of(userMessage("Hi")),
                "p",
                "",
                Collections.nCopies(RunInputLimits.MAX_SELECTED_KEYS + 1, "k")));
        refused(input("t", List.of(userMessage("Hi")), "p", "", List.of("k".repeat(RunInputLimits.MAX_KEY_CHARS + 1))));
        refused(input("t", List.of(userMessage("x".repeat(RunInputLimits.MAX_MESSAGE_CHARS + 1))), "p", "", List.of()));
    }

    @Test
    void theLastMessageIsTheUsersOrTheAnswerToACard() {
        UnaryOperator<String> withRole =
                role -> JSON.createObjectNode().put("role", role).toString();
        refused(input("t", List.of(JSON.readTree(withRole.apply("assistant"))), "p", "", List.of()));
        assertThatCode(() -> RunInputLimits.require(
                        input("t", List.of(JSON.readTree(withRole.apply("tool"))), "p", "", List.of())))
                .doesNotThrowAnyException();
    }
}
