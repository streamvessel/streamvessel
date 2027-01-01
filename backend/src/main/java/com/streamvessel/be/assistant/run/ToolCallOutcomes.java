package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.tool.ToolRun;
import java.util.Map;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * How a tool call ends, in one place: done, refused or nothing to do. The model gets its outcome in
 * the history; the chat gets its own plain text, which the transcript keeps. A refusal's model text
 * may say how to do better (a parameter name, a size); its chat text never does.
 */
final class ToolCallOutcomes {

    /** Why a call did not run, for the model and for the chat. */
    record Refusal(String forModel, String forUser) {

        static Refusal same(String reason) {
            return new Refusal(reason, reason);
        }
    }

    static final Refusal DECLINED = new Refusal(
            "The user declined this change. Nothing was changed.", "You declined this change. Nothing was changed.");
    static final Refusal NOT_ANSWERED =
            new Refusal("The user did not answer, so nothing was changed.", "Not answered. Nothing was changed.");
    static final Refusal MOVED_ON = new Refusal(
            "The user sent a new message first, so nothing was changed.",
            "You sent another message first. Nothing was changed.");
    static final Refusal STOPPED = new Refusal("Stopped by the user. Nothing was done.", "Stopped. Nothing was done.");
    static final Refusal FAILED =
            new Refusal("The request could not be completed.", "This could not be completed. Nothing was changed.");
    static final Refusal STEP_LIMIT = new Refusal(
            "Not run: this request reached its limit of tool calls.",
            "Not run: the request reached its limit of steps.");
    static final Refusal CUT_SHORT = new Refusal(
            "Not run: the answer was cut short. Ask for less at once.",
            "Not run: the assistant's answer was cut short.");
    static final Refusal RESULTS_TOO_LONG = new Refusal(
            "Not run: this answer's results are already too long. Ask for less at once.",
            "Not run: the results so far are too long.");
    static final Refusal TOO_MANY_KEPT = new Refusal(
            "Not run: too many changes, or too much content, to ask about at once. Do it in smaller steps.",
            "Not run: too many changes to ask about at once.");
    static final Refusal UNREACHABLE = new Refusal(
            "Not run: this connection or bucket is not one the user can reach.",
            "Not run: you cannot reach this connection or bucket.");
    static final Refusal UNCHECKED = Refusal.same("Not run: the change could not be checked. Nothing was changed.");
    static final Refusal RECHECK_FAILED =
            Refusal.same("Not run: the change could not be checked again. Nothing was changed.");

    /** What the chat shows for a call the tool itself refused: its words are for the model. */
    static final String TOOL_REFUSED = "Stream Vessel could not do this.";

    /**
     * How a call that had nothing to change starts, for the model and the chat alike, so the web app
     * and the transcript tell it from done. A real tool result is JSON and never starts with it.
     */
    static final String NOTHING_TO_DO = "Nothing to do: ";

    /** The decision in the {@code confirm_change} result for a card the user moved on from. */
    static final String NO_ANSWER = "NO_ANSWER";

    static final int MAX_CHAT_RESULT_CHARS = 300;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private ToolCallOutcomes() {}

    static Refusal invalidArguments(String reason) {
        return new Refusal(reason, "Not run: the assistant asked for it in a way the tool does not take.");
    }

    /** A copy or move that does not overwrite, into a destination that already has files. */
    static Refusal occupied(String where, String toolName) {
        return new Refusal(
                "Not run: " + where + " already has files, and this call does not overwrite."
                        + " Ask the user whether files with the same names should be replaced;"
                        + " only then call it again with overwrite=true.",
                where + " already has files. Nothing was " + (toolName.startsWith("move") ? "moved" : "copied") + ".");
    }

    /** A change on a folder that holds nothing: there is nothing to confirm. */
    static String nothingToDo(ChangeArguments args, ChangeAction action) {
        String done =
                switch (action) {
                    case MOVE -> "moved";
                    case DELETE -> "deleted";
                    case OVERWRITE, CREATE -> "copied";
                    default -> "changed";
                };
        return NOTHING_TO_DO + "There are no files under " + args.prefix() + " in " + args.sourceBucket()
                + ". Nothing was " + done + ".";
    }

    /** Answers a call as refused, to the model and in the chat; nothing runs. */
    static void refuse(
            AssistantThread thread, ToolCall call, Refusal reason, RunEvents events, String parentMessageId) {
        settle(
                thread,
                new ChatTurn.ToolOutcome(call.id(), reason.forModel(), true),
                call,
                "Refused: " + reason.forUser(),
                events,
                parentMessageId);
    }

    /** Answers a call that had nothing to change; the model and the chat get the same words. */
    static void nothingToDo(
            AssistantThread thread, ToolCall call, String outcome, RunEvents events, String parentMessageId) {
        settle(thread, new ChatTurn.ToolOutcome(call.id(), outcome, false), call, outcome, events, parentMessageId);
    }

    /** Answers a call that ran: its result for the model, and a summary for the chat. */
    static void ran(
            AssistantThread thread,
            ToolCall call,
            ToolRun run,
            String content,
            RunEvents events,
            String parentMessageId) {
        settle(
                thread,
                new ChatTurn.ToolOutcome(call.id(), content, run.refused()),
                call,
                summary(run),
                events,
                parentMessageId);
    }

    /**
     * Calls whose cards the user can no longer answer each end as refused. The card on screen gets
     * its {@code confirm_change} result, choice {@code NO_ANSWER}, so the web app closes it and a
     * later Allow cannot reach a dead confirmation. Cards never shown get nothing on the stream.
     */
    static void dropKept(AssistantThread thread, Refusal reason, RunEvents events) {
        while (!thread.kept().isEmpty()) {
            KeptCall dropped = thread.kept().removeFirst();
            refuse(thread, dropped.call().call(), reason, events, null);
            if (dropped.toolCallId().equals(thread.shownCard())) {
                events.send(new AgUiEvent.ToolCallResult(
                        UUID.randomUUID().toString(),
                        dropped.toolCallId(),
                        AssistantText.safeJson(JSON.writeValueAsString(Map.of(
                                "confirmationId",
                                dropped.card().confirmationId(),
                                "choice",
                                NO_ANSWER,
                                "decision",
                                NO_ANSWER)))));
            }
        }
        thread.showCard(null);
    }

    /** What the chat shows for a call that ran: never file contents, never a link. */
    static String summary(ToolRun run) {
        if (run.refused()) {
            return "Refused: " + TOOL_REFUSED;
        }
        return run.content().startsWith(NOTHING_TO_DO) ? run.content() : "Done.";
    }

    private static void settle(
            AssistantThread thread,
            ChatTurn.ToolOutcome outcome,
            ToolCall call,
            String chatText,
            RunEvents events,
            String parentMessageId) {
        thread.add(outcome);
        String shown =
                chatText.length() <= MAX_CHAT_RESULT_CHARS ? chatText : chatText.substring(0, MAX_CHAT_RESULT_CHARS);
        thread.recordChatResult(call.id(), shown);
        events.send(new AgUiEvent.ToolCallStart(call.id(), call.name(), parentMessageId));
        events.send(new AgUiEvent.ToolCallArgs(
                call.id(), AssistantText.safeJson(JSON.writeValueAsString(call.arguments()))));
        events.send(new AgUiEvent.ToolCallEnd(call.id()));
        events.send(new AgUiEvent.ToolCallResult(
                UUID.randomUUID().toString(), call.id(), AssistantText.withoutImages(shown)));
    }
}
