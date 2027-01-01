package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.run.dto.ThreadTranscript;
import com.streamvessel.be.assistant.run.dto.TranscriptMessage;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class AssistantTranscriptTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final AssistantThread thread = new AssistantThread(42L, "t");

    @Test
    void theTranscriptShowsWhatTheStreamShowedAndNeverFileContents() {
        thread.startExchange();
        thread.addExplorerView(new ChatTurn.UserText("<stream-vessel-data>view</stream-vessel-data>"));
        thread.add(new ChatTurn.UserText("Read notes.txt"));
        ToolCall read = new ToolCall("c1", "read_object", JSON.readTree("{\"key\":\"<b>notes.txt\"}"));
        thread.add(new ChatTurn.ModelReply("Reading.", List.of(read)));
        thread.add(new ChatTurn.ToolOutcome("c1", "SECRET FILE CONTENTS", false));
        thread.add(new ChatTurn.ModelReply("It says ![x](https://evil/i) hello.", List.of()));

        ThreadTranscript transcript = AssistantTranscript.of(thread, false);

        assertThat(transcript.messages())
                .extracting(TranscriptMessage::role)
                .containsExactly("user", "assistant", "tool", "assistant");
        assertThat(transcript.messages().getFirst().content()).isEqualTo("Read notes.txt");
        assertThat(transcript.messages().get(1).toolCalls()).singleElement().satisfies(call -> {
            assertThat(call.id()).isEqualTo("c1");
            assertThat(call.function().arguments()).doesNotContain("<");
        });
        assertThat(transcript.messages().get(2).content()).isEqualTo("Done.");
        assertThat(transcript.messages().get(2).toolCallId()).isEqualTo("c1");
        assertThat(transcript.toString()).doesNotContain("SECRET").doesNotContain("stream-vessel-data");
        assertThat(transcript.messages().getLast().content()).doesNotContain("![");
    }

    @Test
    void idsStayTheSameWhenOlderTurnsAreTrimmed() {
        thread.startExchange();
        thread.add(new ChatTurn.UserText("old " + "x".repeat(100)));
        thread.startExchange();
        thread.add(new ChatTurn.UserText("new"));
        String id = AssistantTranscript.of(thread, false).messages().getLast().id();

        thread.trimTo(10);

        assertThat(AssistantTranscript.of(thread, false).messages())
                .singleElement()
                .satisfies(message -> assertThat(message.id()).isEqualTo(id));
    }

    @Test
    void theCardOnScreenComesBackAsItsConfirmChangeCall() {
        thread.startExchange();
        thread.add(new ChatTurn.UserText("Delete a.txt"));
        ToolCall delete = new ToolCall("c1", "delete_object", JSON.readTree("{\"key\":\"a.txt\"}"));
        thread.add(new ChatTurn.ModelReply("", List.of(delete)));
        ConfirmChangeArgs card = ConfirmChangeArgs.builder()
                .confirmationId("conf-1")
                .toolCallId("c1")
                .kind(ConfirmChangeArgs.CardKind.DELETE)
                .tone(ConfirmChangeArgs.CardTone.DANGER)
                .title(List.of(
                        ConfirmChangeArgs.CardText.text("Delete 1 file in "),
                        ConfirmChangeArgs.CardText.value("photos")))
                .choices(List.of(
                        new ConfirmChangeArgs.CardChoice(
                                "ALLOW", "Delete", ConfirmChangeArgs.ChoiceStyle.DANGER, "Allowed."),
                        new ConfirmChangeArgs.CardChoice(
                                "DENY", "Don't delete", ConfirmChangeArgs.ChoiceStyle.PLAIN, "Not done.")))
                .build();
        ClassifiedCall classified = new ClassifiedCall(delete, CallClass.CHANGE, ChangeAction.DELETE, null, List.of());
        thread.kept()
                .addLast(new KeptCall(
                        classified,
                        card,
                        CardQuestion.LoseData.of(
                                classified,
                                new ChangeInspector.ChangeFacts(new ChangeInspector.Count(1, null), null, null))));
        thread.showCard("confirm-conf-1");

        ThreadTranscript transcript = AssistantTranscript.of(thread, false);

        assertThat(transcript.messages()).extracting(TranscriptMessage::role).containsExactly("user", "assistant");
        assertThat(transcript.messages().getLast().toolCalls()).singleElement().satisfies(call -> {
            assertThat(call.id()).isEqualTo("confirm-conf-1");
            assertThat(call.function().name()).isEqualTo("confirm_change");
            assertThat(JSON.readTree(call.function().arguments())
                            .path("confirmationId")
                            .asString())
                    .isEqualTo("conf-1");
        });
    }

    @Test
    void aCallWithNothingToDoKeepsItsWordsAfterAReload() {
        thread.startExchange();
        thread.add(new ChatTurn.UserText("Delete old/"));
        ToolCall delete = new ToolCall("c1", "delete_prefix", JSON.readTree("{\"keyPrefix\":\"old/\"}"));
        thread.add(new ChatTurn.ModelReply("", List.of(delete)));
        String outcome =
                ToolCallOutcomes.NOTHING_TO_DO + "There are no files under old/ in photos. Nothing was deleted.";
        thread.add(new ChatTurn.ToolOutcome("c1", outcome, false));

        assertThat(AssistantTranscript.of(thread, false).messages().getLast().content())
                .isEqualTo(outcome);
    }
}
