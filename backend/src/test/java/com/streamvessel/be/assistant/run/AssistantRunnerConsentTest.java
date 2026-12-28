package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** When consent lets a change run without a card, and when it never does. */
class AssistantRunnerConsentTest extends AssistantRunnerHarness {

    @Test
    void consentLetsAChangeOnTheBucketOnScreenRunWithoutAsking() {
        when(consents.covers(any(), eq(CONNECTION), eq(List.of("photos")))).thenReturn(true);
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        model("Deleted.");

        List<AgUiEvent> events = say("Delete a.txt");

        assertThat(asked(events)).isFalse();
        verify(tools).run(any(), eq("delete_object"), any());
    }

    /** Consent on a destination, such as a sharer's folder, must not reopen the copy-out path. */
    @Test
    void aWriteBeyondTheBucketOnScreenAsksWhateverTheConsent() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        model("", call("c1", "write_object", "\"bucket\":\"sharers-folder\",\"key\":\"copy.txt\",\"content\":\"x\""));

        List<AgUiEvent> events = say("Copy it there");

        assertThat(asked(events)).isTrue();
        verify(tools, never()).run(any(), eq("write_object"), any());
    }

    @Test
    void aChangeAfterReadingAnotherConnectionAsksWhateverTheConsent() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        UUID other = UUID.fromString("22222222-2222-2222-2222-222222222222");
        model(
                "",
                new ToolCall(
                        "c0",
                        "read_object",
                        JSON.readTree("{\"connectionId\":\"" + other + "\",\"bucket\":\"b\",\"key\":\"k\"}")));
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));

        List<AgUiEvent> events = say("Read that, then delete a.txt");

        assertThat(asked(events)).isTrue();
        verify(tools, never()).run(any(), eq("delete_object"), any());
    }

    @Test
    void consentNeverCoversACallOverAThousandObjects() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        counts(new ChangeInspector.Count(1001, null));
        model("", call("c1", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\""));

        assertThat(asked(say("Clear logs"))).isTrue();
    }

    @Test
    void aRunsChangesUnderConsentPastAThousandAsk() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        counts(new ChangeInspector.Count(600, null));
        model(
                "",
                call("c1", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"a/\""),
                call("c2", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"b/\""));

        List<AgUiEvent> events = say("Clear both");

        verify(tools).run(any(), eq("delete_prefix"), any());
        assertThat(asked(events)).isTrue();
    }

    @Test
    void theUsersHourlyBudgetOverridesConsent() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        when(budget.trySpend(any(), anyLong())).thenReturn(false);
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));

        assertThat(asked(say("Delete a.txt"))).isTrue();
    }

    /** What was read stays in the history, so a later message's write must still ask. */
    @Test
    void aReadOfAnotherConnectionCountsForTheRestOfTheThread() {
        UUID other = UUID.fromString("22222222-2222-2222-2222-222222222222");
        model(
                "",
                new ToolCall(
                        "c0",
                        "read_object",
                        JSON.readTree("{\"connectionId\":\"" + other + "\",\"bucket\":\"b\",\"key\":\"k\"}")));
        model("Read it.");
        say("Summarise my contracts");
        model("", call("c1", "write_object", "\"bucket\":\"photos\",\"key\":\"out.txt\",\"content\":\"x\""));

        List<AgUiEvent> events = say("Now look at notes.txt");

        assertThat(asked(events)).isTrue();
        verify(tools, never()).run(any(), eq("write_object"), any());
    }

    /** list_connections names every connection: a change after it reaches beyond the view. */
    @Test
    void aChangeAfterListingConnectionsAsksWhateverTheConsent() {
        when(consents.covers(any(), any(), any())).thenReturn(true);
        model("", new ToolCall("c0", "list_connections", JSON.createObjectNode()));
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));

        List<AgUiEvent> events = say("Which connections do I have? Then delete a.txt");

        assertThat(asked(events)).isTrue();
        verify(tools, never()).run(any(), eq("delete_object"), any());
    }
}
