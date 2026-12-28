package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.assistant.aiservice.AiServiceErrorCode;
import com.streamvessel.be.assistant.aiservice.AiServiceException;
import com.streamvessel.be.assistant.aiservice.ChatRequest;
import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ModelAnswer;
import com.streamvessel.be.assistant.tool.ToolRun;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** Messages sent while a run answers, and Stop. */
class AssistantRunnerQueueTest extends AssistantRunnerHarness {

    @Test
    void aMessageSentDuringTheAnswerJoinsBeforeTheNextCall() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        script.addLast(new ModelAnswer("Looking.", List.of(), "m", false));
        model("Both done.");
        doAnswer(call -> {
                    if (script.size() == 2) {
                        active.queue(new ActiveRun.QueuedMessage("q1", "and also b.txt"));
                    }
                    return script.removeFirst();
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = say("Look at a.txt", active);

        assertThat(customNames(events)).containsExactly(AgUiEvent.QUEUED_MESSAGE_TAKEN);
        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);
        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getValue().turns().getLast()).isEqualTo(new ChatTurn.UserText("and also b.txt"));
        assertThat(active.queue(new ActiveRun.QueuedMessage("q2", "late")))
                .isEqualTo(ActiveRun.Queueing.RUN_NOT_ACTIVE);
    }

    @Test
    void aMessageQueuedWhileAChangeWaitsToAskReplacesTheQuestion() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        model("Ok, not deleting.");
        doAnswer(call -> {
                    if (script.size() == 2) {
                        active.queue(new ActiveRun.QueuedMessage("q1", "wait, don't"));
                    }
                    return script.removeFirst();
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = say("Delete a.txt", active);

        assertThat(asked(events)).isFalse();
        verify(tools, never()).run(any(), eq("delete_object"), any());
        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);
    }

    @Test
    void aMessageSentAfterAnAllowIsNotCoveredByIt() {
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        say("Delete a.txt");
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        model("Deleted a.txt.");
        model("", call("c2", "delete_object", "\"bucket\":\"photos\",\"key\":\"b.txt\""));
        doAnswer(call -> {
                    if (script.size() == 2) {
                        active.queue(new ActiveRun.QueuedMessage("q1", "now b.txt"));
                    }
                    return script.removeFirst();
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = answer("confirm-conf-c1", "conf-c1", "ALLOW", active);

        assertThat(asked(events)).isTrue();
        verify(tools, times(1)).run(any(), eq("delete_object"), any());
    }

    @Test
    void stopDuringTheAnswerEndsTheRunWithoutAnErrorAndRunsNothingMore() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        model(
                "",
                call("c1", "read_object", "\"bucket\":\"photos\",\"key\":\"a\""),
                call("c2", "read_object", "\"bucket\":\"photos\",\"key\":\"b\""));
        doAnswer(call -> {
                    if (call.getArgument(1, String.class).equals("read_object")) {
                        active.stop();
                    }
                    return new ToolRun("{}", false);
                })
                .when(tools)
                .run(any(), anyString(), any());

        List<AgUiEvent> events = say("Read both", active);

        verify(tools, times(1)).run(any(), eq("read_object"), any());
        verify(clients, times(1)).send(any(), any());
        assertThat(customNames(events)).containsExactly(AgUiEvent.STOPPED);
        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);
        assertThat(events).noneMatch(AgUiEvent.RunError.class::isInstance);
    }

    @Test
    void stopWhileAnAllowedFolderIsCountedAgainLeavesItUnchanged() {
        model("", call("c1", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\""));
        counts(new ChangeInspector.Count(5, null));
        say("Clear logs");
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        doAnswer(call -> {
                    active.stop();
                    return new ChangeInspector.ChangeFacts(new ChangeInspector.Count(5, null), null, null);
                })
                .when(inspector)
                .inspect(any(), any());

        List<AgUiEvent> events = answer("confirm-conf-c1", "conf-c1", "ALLOW", active);

        verify(tools, never()).run(any(), eq("delete_prefix"), any());
        assertThat(customNames(events)).containsExactly(AgUiEvent.STOPPED);
    }

    @Test
    void stopWhileAChangeIsInspectedNeitherAsksNorRunsIt() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        doAnswer(call -> {
                    active.stop();
                    return new ChangeInspector.ChangeFacts(new ChangeInspector.Count(1, null), null, null);
                })
                .when(inspector)
                .inspect(any(), any());

        List<AgUiEvent> events = say("Delete a.txt", active);

        verify(tools, never()).run(any(), eq("delete_object"), any());
        assertThat(asked(events)).isFalse();
        assertThat(customNames(events)).containsExactly(AgUiEvent.STOPPED);
    }

    @Test
    void stopWhileTheAiServiceThinksEndsTheRunQuietly() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        doAnswer(call -> {
                    active.stop();
                    throw new AiServiceException(AiServiceErrorCode.AiServiceUnavailable, null, "aborted");
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = say("Think hard", active);

        assertThat(customNames(events)).containsExactly(AgUiEvent.STOPPED);
        assertThat(events).noneMatch(AgUiEvent.RunError.class::isInstance);
    }

    @Test
    void aMessageAcceptedBeforeStopIsStillTakenBeforeTheRunFinishes() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        doAnswer(call -> {
                    active.queue(new ActiveRun.QueuedMessage("q1", "and this"));
                    active.stop();
                    throw new AiServiceException(AiServiceErrorCode.AiServiceUnavailable, null, "aborted");
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = say("Think", active);

        assertThat(customNames(events)).containsExactly(AgUiEvent.QUEUED_MESSAGE_TAKEN, AgUiEvent.STOPPED);
        assertThat(events.getLast()).isInstanceOf(AgUiEvent.RunFinished.class);
    }

    @Test
    void aRunThatFailsGivesBackTheMessagesItNeverTook() {
        ActiveRun active = ActiveRun.detached(42L, THREAD);
        doAnswer(call -> {
                    active.queue(new ActiveRun.QueuedMessage("q1", "and this"));
                    throw new AiServiceException(AiServiceErrorCode.AiServiceUnavailable, null, "down");
                })
                .when(clients)
                .send(any(), any());

        List<AgUiEvent> events = say("Hello", active);

        assertThat(events.getLast())
                .isInstanceOfSatisfying(
                        AgUiEvent.RunError.class,
                        error -> assertThat(error.metadata()).containsEntry("untakenMessageIds", List.of("q1")));
    }
}
