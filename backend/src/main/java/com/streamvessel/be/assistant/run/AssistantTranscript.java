package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.run.dto.ThreadTranscript;
import com.streamvessel.be.assistant.run.dto.TranscriptMessage;
import com.streamvessel.be.assistant.run.dto.TranscriptToolCall;
import com.streamvessel.be.assistant.tool.ToolRun;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import tools.jackson.databind.json.JsonMapper;

/**
 * A thread rebuilt as the stream showed it: the same text filtering, a tool's summary in place of
 * its result, and the card waiting for an answer as its {@code confirm_change} call. A call still
 * waiting for the user appears only as that card.
 */
final class AssistantTranscript {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private AssistantTranscript() {}

    static ThreadTranscript of(AssistantThread thread, boolean running) {
        List<AssistantThread.IdentifiedTurn> turns = thread.transcriptTurns();
        Set<String> answered = new HashSet<>();
        turns.forEach(identified -> {
            if (identified.turn() instanceof ChatTurn.ToolOutcome outcome) {
                answered.add(outcome.toolCallId());
            }
        });
        List<TranscriptMessage> messages = new ArrayList<>();
        for (AssistantThread.IdentifiedTurn identified : turns) {
            switch (identified.turn()) {
                case ChatTurn.UserText text ->
                    messages.add(new TranscriptMessage(
                            identified.id(), "user", AssistantText.withoutImages(text.text()), null, null));
                case ChatTurn.ModelReply reply -> {
                    List<TranscriptToolCall> calls = reply.toolCalls().stream()
                            .filter(call -> answered.contains(call.id()))
                            .map(AssistantTranscript::toolCall)
                            .toList();
                    String text = reply.text() == null ? "" : AssistantText.withoutImages(reply.text());
                    if (!text.isBlank() || !calls.isEmpty()) {
                        messages.add(new TranscriptMessage(
                                identified.id(),
                                "assistant",
                                text.isBlank() ? null : text,
                                calls.isEmpty() ? null : calls,
                                null));
                    }
                }
                case ChatTurn.ToolOutcome outcome ->
                    messages.add(new TranscriptMessage(
                            identified.id(),
                            "tool",
                            AssistantText.withoutImages(thread.chatResult(outcome.toolCallId())
                                    .orElseGet(() -> ToolCallOutcomes.summary(
                                            new ToolRun(outcome.content(), outcome.refused())))),
                            null,
                            outcome.toolCallId()));
            }
        }
        KeptCall waiting = thread.kept().peekFirst();
        if (waiting != null && waiting.toolCallId().equals(thread.shownCard())) {
            messages.add(new TranscriptMessage(
                    "card-" + waiting.toolCallId(),
                    "assistant",
                    null,
                    List.of(TranscriptToolCall.of(
                            waiting.toolCallId(),
                            AssistantRunner.CONFIRM_TOOL,
                            AssistantText.safeJson(JSON.writeValueAsString(waiting.card())))),
                    null));
        }
        return new ThreadTranscript(
                thread.threadId(), running, !running && thread.interrupted(), List.copyOf(messages));
    }

    private static TranscriptToolCall toolCall(ToolCall call) {
        return TranscriptToolCall.of(
                call.id(), call.name(), AssistantText.safeJson(JSON.writeValueAsString(call.arguments())));
    }
}
