package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import com.streamvessel.be.assistant.aiservice.ChatTurn;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedDeque;

/**
 * One conversation, held in memory: the turns sent to the AI service, the calls waiting for the
 * user, and the AI service its first run used. The tool-call count and the changes allowed cover the
 * current exchange, from the user's message through every answer to its cards. Guarded by its
 * owner's single run.
 */
final class AssistantThread {

    private final Long userId;
    private final String threadId;
    private final List<ChatTurn> turns = new ArrayList<>();
    /** Each turn's length, measured once: a tool call's arguments can be a megabyte to serialise. */
    private final List<Integer> lengths = new ArrayList<>();

    private final Set<ChatTurn> explorerViews = Collections.newSetFromMap(new IdentityHashMap<>());
    /** What the chat showed for each call's result, by call id: the transcript shows the same. */
    private final Map<String, String> chatResults = new HashMap<>();
    /** Turns dropped from the front so far, so a turn's id survives trimming. */
    private long trimmed;

    private final Deque<KeptCall> kept = new ConcurrentLinkedDeque<>();
    private volatile Instant lastUsed = Instant.now();
    /** Kept up to date by {@link #add} and {@link #trimTo}, so the sweep reads it without the turns. */
    private volatile int size;
    /** Where the current exchange starts in {@link #turns}: trimming never reaches it. */
    private int exchangeStart;

    private int toolCalls;
    /** The card groups the user allowed in this exchange. */
    private final Set<Object> allowedChanges = new HashSet<>();

    /** The explorer view with the selected files, held back until its bucket may be read. */
    private WithheldSelection withheldSelection;

    private boolean selectionReleased;

    private record WithheldSelection(UUID connectionId, String bucket, ChatTurn.UserText view) {}

    private UUID aiServiceId;
    private AiServiceAddress aiServiceAddress;

    AssistantThread(Long userId, String threadId) {
        this.userId = userId;
        this.threadId = threadId;
    }

    Long userId() {
        return userId;
    }

    String threadId() {
        return threadId;
    }

    synchronized List<ChatTurn> turns() {
        return List.copyOf(turns);
    }

    synchronized void add(ChatTurn turn) {
        turns.add(turn);
        int length = length(turn);
        lengths.add(length);
        size += length;
    }

    /** What the explorer shows: sent to the model, never shown back in the transcript. */
    synchronized void addExplorerView(ChatTurn.UserText view) {
        add(view);
        explorerViews.add(view);
    }

    /** The turns as the user sees them, each with an id that stays the same as older turns are trimmed. */
    synchronized List<IdentifiedTurn> transcriptTurns() {
        List<IdentifiedTurn> shown = new ArrayList<>();
        for (int i = 0; i < turns.size(); i++) {
            if (!explorerViews.contains(turns.get(i))) {
                shown.add(new IdentifiedTurn("turn-" + (trimmed + i), turns.get(i)));
            }
        }
        return shown;
    }

    record IdentifiedTurn(String id, ChatTurn turn) {}

    /** A new message from the user starts an exchange: its counts start again. */
    synchronized void startExchange() {
        exchangeStart = turns.size();
        toolCalls = 0;
        allowedChanges.clear();
        withheldSelection = null;
        selectionReleased = false;
    }

    /** Holds back {@code view}, the explorer view with the selected files, while its bucket may not be read. */
    synchronized void withholdSelection(UUID connectionId, String bucket, ChatTurn.UserText view) {
        withheldSelection = new WithheldSelection(connectionId, bucket, view);
    }

    /** The bucket may now be read: its withheld selection joins the history before the model is next asked. */
    synchronized void releaseSelection(UUID connectionId, String bucket) {
        selectionReleased |= withheldSelection != null
                && Objects.equals(withheldSelection.connectionId(), connectionId)
                && Objects.equals(withheldSelection.bucket(), bucket);
    }

    /**
     * Adds a released selection to the history. Called only when no tool result is missing, since
     * some AI services refuse a message between a call and its result.
     */
    synchronized void addReleasedSelection() {
        if (selectionReleased) {
            addExplorerView(withheldSelection.view());
            withheldSelection = null;
            selectionReleased = false;
        }
    }

    int toolCalls() {
        return toolCalls;
    }

    void countToolCall() {
        toolCalls++;
    }

    void allowChange(Object cardGroup) {
        allowedChanges.add(cardGroup);
    }

    void withdrawChange(Object cardGroup) {
        allowedChanges.remove(cardGroup);
    }

    boolean changeAllowed(Object cardGroup) {
        return allowedChanges.contains(cardGroup);
    }

    /** The AI service the thread is bound to, null before its first run. */
    synchronized UUID aiServiceId() {
        return aiServiceId;
    }

    /** Where an AI service sends what it is given. */
    record AiServiceAddress(AiServiceKind kind, URI baseUrl) {}

    /**
     * Binds the thread to its first AI service and that service's address, since its history holds
     * what was read; false for another service, or for the same one moved to another address.
     */
    synchronized boolean runsOn(UUID id, AiServiceAddress address) {
        if (aiServiceId == null) {
            aiServiceId = id;
            aiServiceAddress = address;
        }
        return aiServiceId.equals(id) && aiServiceAddress.equals(address);
    }

    /**
     * True from a run's start until it finishes, so a run that ended any other way (the client
     * left, an error) shows as interrupted in the transcript.
     */
    private volatile boolean interrupted;

    boolean interrupted() {
        return interrupted;
    }

    void runStarted() {
        interrupted = true;
    }

    void runFinished() {
        interrupted = false;
    }

    /** The confirm_change call whose card the web app shows, until it is answered or dropped. */
    private volatile String shownCard;

    String shownCard() {
        return shownCard;
    }

    void showCard(String toolCallId) {
        shownCard = toolCallId;
    }

    Deque<KeptCall> kept() {
        return kept;
    }

    void touch() {
        lastUsed = Instant.now();
    }

    Instant lastUsed() {
        return lastUsed;
    }

    /**
     * Drops the oldest exchanges, whole, until the rest fit in {@code maxChars}, so the history
     * still starts at a user's message and never holds a tool call without its result. Never drops
     * the current exchange: false when even that alone does not fit.
     */
    synchronized boolean trimTo(int maxChars) {
        while (size > maxChars && exchangeStart > 0) {
            dropFirst();
            while (exchangeStart > 0 && !(turns.getFirst() instanceof ChatTurn.UserText)) {
                dropFirst();
            }
        }
        return size <= maxChars;
    }

    synchronized void recordChatResult(String toolCallId, String text) {
        chatResults.put(toolCallId, text);
    }

    synchronized Optional<String> chatResult(String toolCallId) {
        return Optional.ofNullable(chatResults.get(toolCallId));
    }

    private void dropFirst() {
        ChatTurn dropped = turns.removeFirst();
        int length = lengths.removeFirst();
        if (dropped instanceof ChatTurn.ToolOutcome outcome) {
            chatResults.remove(outcome.toolCallId());
        }
        explorerViews.remove(dropped);
        size -= length;
        exchangeStart--;
        trimmed++;
    }

    /** The thread's length in characters. Safe to read from any thread. */
    int size() {
        return size;
    }

    private static int length(ChatTurn turn) {
        return switch (turn) {
            case ChatTurn.UserText text -> text.text().length();
            case ChatTurn.ModelReply reply ->
                (reply.text() == null ? 0 : reply.text().length())
                        + reply.toolCalls().stream()
                                .mapToInt(call -> call.arguments().toString().length()
                                        + call.name().length())
                                .sum();
            case ChatTurn.ToolOutcome outcome -> outcome.content().length();
        };
    }
}
