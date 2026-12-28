package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ChatRequest;
import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ModelAnswer;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.tool.ToolRun;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** The limits a run holds a model to: tool calls, sizes, cut answers, bad arguments. */
class AssistantRunnerLimitsTest extends AssistantRunnerHarness {

    @Test
    void fiftyToolCallsEndTheRun() {
        for (int i = 0; i < 51; i++) {
            model("", call("c" + i, "list_objects", "\"bucket\":\"photos\""));
        }

        List<AgUiEvent> events = say("Loop");

        assertThat(events.getLast())
                .isInstanceOfSatisfying(
                        AgUiEvent.RunError.class,
                        error -> assertThat(error.code()).isEqualTo("RunLimitReached"));
    }

    @Test
    void aCallWhoseArgumentsDoNotMatchTheSchemaIsRefusedBeforeItIsClassified() {
        when(tools.argumentRefusal(eq("write_object"), any()))
                .thenReturn(java.util.Optional.of("Argument 'overwrite' must be a JSON boolean."));
        model(
                "",
                call(
                        "c1",
                        "write_object",
                        "\"bucket\":\"photos\",\"key\":\"a.txt\",\"content\":\"x\",\"overwrite\":\"True\""));
        model("ok");

        List<AgUiEvent> events = say("Write it");

        verify(tools, never()).run(any(), eq("write_object"), any());
        assertThat(asked(events)).isFalse();
    }

    @Test
    void callsFromAnAnswerCutShortAreRefused() {
        script.addLast(new ModelAnswer(
                "",
                List.of(call("c1", "write_object", "\"bucket\":\"photos\",\"key\":\"k\",\"content\":\"par\"")),
                "m",
                true));
        model("ok");

        say("Write");

        verify(tools, never()).run(any(), eq("write_object"), any());
    }

    @Test
    void anOversizedResultIsCutBeforeItJoinsTheHistory() {
        when(tools.run(any(), eq("read_object"), any())).thenReturn(new ToolRun("x".repeat(300_000), false));
        model("", call("c1", "read_object", "\"bucket\":\"photos\",\"key\":\"big\""));
        model("Long file.");

        List<AgUiEvent> events = say("Read big");

        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);
        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getValue().turns().getLast())
                .isInstanceOfSatisfying(
                        ChatTurn.ToolOutcome.class,
                        outcome -> assertThat(outcome.content().length())
                                .isLessThan(AssistantRunner.MAX_TOOL_RESULT_CHARS + 100));
        assertThat(sent.getValue().turns().getFirst()).isInstanceOf(ChatTurn.UserText.class);
    }

    /** An empty turn in the history would make the AI service refuse every later request. */
    @Test
    void anEmptyAnswerEndsTheRunAndStaysOutOfTheHistory() {
        model("");
        List<AgUiEvent> events = say("Hello");
        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);

        model("Hi.");
        say("Hello again");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getValue().turns()).noneMatch(ChatTurn.ModelReply.class::isInstance);
    }

    @Test
    void anOversizedReplyIsCutBeforeItJoinsTheHistory() {
        model("y".repeat(AssistantRunner.MAX_REPLY_CHARS + 10));
        say("Talk");
        model("Ok.");
        say("Again");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getValue().turns())
                .filteredOn(ChatTurn.ModelReply.class::isInstance)
                .singleElement()
                .isInstanceOfSatisfying(
                        ChatTurn.ModelReply.class,
                        reply -> assertThat(reply.text()).hasSize(AssistantRunner.MAX_REPLY_CHARS));
    }

    @Test
    void callsPastTheThreadsSizeAreRefusedBeforeTheyRun() {
        when(tools.run(any(), eq("read_object"), any()))
                .thenReturn(new ToolRun("x".repeat(AssistantRunner.MAX_TOOL_RESULT_CHARS), false));
        ToolCall[] reads = new ToolCall[6];
        for (int i = 0; i < reads.length; i++) {
            reads[i] = call("c" + i, "read_object", "\"bucket\":\"photos\",\"key\":\"k" + i + "\"");
        }
        model("", reads);
        model("ok");

        say("Read them all");

        // Four results fill the thread's 200,000 characters: the fifth and sixth never run.
        verify(tools, times(4)).run(any(), eq("read_object"), any());
    }
}
