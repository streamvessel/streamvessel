package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ChatRequest;
import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.permission.BucketPermission;
import com.streamvessel.be.assistant.run.ChangeInspector.Count;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.service.share.ShareScope;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** The two rules of docs/design-notes/assistant.md, Assistant rules: what asks, and what one answer covers. */
class AssistantRunnerRulesTest extends AssistantRunnerHarness {

    // --- rule 1: ask once before a bucket's data goes to the AI -----------------------------------

    @Test
    void aReadOfABucketTheAssistantMayNotReadAsksFirst() {
        mayRead(false);
        model("", call("c1", "list_objects", "\"bucket\":\"photos\""));

        List<AgUiEvent> events = say("What is here?");

        assertThat(asked(events)).isTrue();
        assertThat(questionsAsked()).containsExactly(new CardQuestion.ReadBucket(CONNECTION, "photos"));
        verify(cards).card(any(), any(), any(), eq("Work (Claude) · Anthropic"));
        verify(tools, never()).run(any(), eq("list_objects"), any());
    }

    /** One step that reads two new buckets asks once, for both; Allow lets it read both. */
    @Test
    void readsOfSeveralBucketsInOneStepShareOneCard() {
        mayRead(false);
        model(
                "",
                call("c1", "list_objects", "\"bucket\":\"photos\""),
                call("c2", "list_objects", "\"bucket\":\"backup\""));
        model("Compared.");

        assertThat(asked(say("What is in photos but not in backup?"))).isTrue();
        CardQuestion.ReadBucket both = new CardQuestion.ReadBucket(List.of(
                new CardQuestion.BucketPlace(CONNECTION, "photos"),
                new CardQuestion.BucketPlace(CONNECTION, "backup")));
        assertThat(questionsAsked()).containsExactly(both);

        when(permissions.mayRead(any(), any(), any(), eq("photos"))).thenReturn(true);
        when(permissions.mayRead(any(), any(), any(), eq("backup"))).thenReturn(true);
        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isFalse();
        verify(permissions).allowReading(any(), any(), eq(CONNECTION), eq("photos"));
        verify(permissions).allowReading(any(), any(), eq(CONNECTION), eq("backup"));
        verify(tools, times(2)).run(any(), eq("list_objects"), any());
    }

    @Test
    void listingConnectionsAndBucketsNeverAsks() {
        mayRead(false);
        model(
                "",
                new ToolCall("c0", "list_connections", JSON.createObjectNode()),
                call("c1", "list_buckets", "\"pageSize\":10"));
        model("Two.");

        assertThat(asked(say("What do I have?"))).isFalse();
        verify(tools).run(any(), eq("list_connections"), any());
        verify(tools).run(any(), eq("list_buckets"), any());
    }

    @Test
    void allowingAReadIsKeptAndRunsTheCall() {
        mayRead(false);
        model("", call("c1", "list_objects", "\"bucket\":\"photos\""));
        say("What is here?");
        model("Three files.");
        mayRead(true);

        answer("confirm-conf-c1", "conf-c1", "ALLOW");

        verify(permissions).allowReading(any(), eq(AI_SERVICE), eq(CONNECTION), eq("photos"));
        verify(tools).run(any(), eq("list_objects"), any());
    }

    @Test
    void readsOfOneBucketShareOneCard() {
        mayRead(false);
        model(
                "",
                call("c1", "read_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""),
                call("c2", "read_object", "\"bucket\":\"photos\",\"key\":\"b.txt\""),
                call("c3", "read_object", "\"bucket\":\"photos\",\"key\":\"c.txt\""));
        List<AgUiEvent> events = say("Read all three");
        assertThat(questionsAsked()).hasSize(1);
        mayRead(true);
        model("Read.");

        List<AgUiEvent> answered = answer("confirm-conf-c1", "conf-c1", "ALLOW");

        assertThat(asked(answered)).isFalse();
        verify(tools, times(3)).run(any(), eq("read_object"), any());
    }

    @Test
    void aDeniedReadRefusesTheCallsUnderItsCard() {
        mayRead(false);
        model(
                "",
                call("c1", "read_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""),
                call("c2", "read_object", "\"bucket\":\"photos\",\"key\":\"b.txt\""));
        say("Read both");
        model("Not read.");

        answer("confirm-conf-c1", "conf-c1", "DENY");

        verify(tools, never()).run(any(), eq("read_object"), any());
        verify(permissions, never()).allowReading(any(), any(), any(), any());
    }

    /** Otherwise files could be brought from a bucket the assistant may not read into one it may. */
    @Test
    void aCopyFromABucketTheAssistantMayNotReadAsks() {
        when(permissions.mayRead(any(), any(), any(), eq("private"))).thenReturn(false);
        model(
                "",
                call(
                        "c1",
                        "copy_object",
                        "\"sourceBucket\":\"private\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\","
                                + "\"destinationKey\":\"a\""));

        List<AgUiEvent> events = say("Copy it here");

        assertThat(asked(events)).isTrue();
        assertThat(questionsAsked().getLast()).isInstanceOfSatisfying(CardQuestion.CopyOut.class, copy -> {
            assertThat(copy.source()).isEqualTo("private");
            assertThat(copy.sourceUnread()).isTrue();
        });
        verify(tools, never()).run(any(), eq("copy_object"), any());
    }

    @Test
    void aCopyInsideOneBucketReadsNothingNew() {
        mayRead(false);
        model(
                "",
                call(
                        "c1",
                        "copy_object",
                        "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\","
                                + "\"destinationKey\":\"b\""));
        model("Copied.");

        assertThat(asked(say("Duplicate a"))).isFalse();
    }

    @Test
    void theModelSeesNoSelectedFilesUntilTheBucketMayBeRead() {
        mayRead(false);
        selectedKeys = List.of("secret.txt");
        model("Hello.");

        say("Hi");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients).send(any(), sent.capture());
        assertThat(sent.getValue().turns().toString()).doesNotContain("secret.txt");
    }

    @Test
    void theModelSeesSelectedFilesOnceTheBucketMayBeRead() {
        selectedKeys = List.of("notes.txt");
        model("Hello.");

        say("Hi");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients).send(any(), sent.capture());
        assertThat(sent.getValue().turns().toString()).contains("notes.txt");
    }

    @Test
    void theSelectedFilesReachTheModelOnceTheUserAllowsTheBucket() {
        mayRead(false);
        selectedKeys = List.of("secret.txt");
        model("", call("c1", "list_objects", "\"bucket\":\"photos\""));
        say("Summarise the selected files");
        model("It is a note.");
        mayRead(true);

        answer("confirm-conf-c1", "conf-c1", "ALLOW");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getAllValues().getFirst().turns().toString()).doesNotContain("secret.txt");
        List<ChatTurn> turns = sent.getValue().turns();
        assertThat(turns.toString()).contains("secret.txt");
        // After the call's result, never between a call and its result.
        assertThat(turns.getLast())
                .isInstanceOfSatisfying(
                        ChatTurn.UserText.class, view -> assertThat(view.text()).contains("secret.txt"));
    }

    @Test
    void theSelectedFilesReachTheModelWhenTheCardAlsoAllowsAnotherBucket() {
        mayRead(false);
        selectedKeys = List.of("secret.txt");
        model(
                "",
                call("c1", "list_objects", "\"bucket\":\"photos\""),
                call("c2", "list_objects", "\"bucket\":\"music\""));
        say("Compare the selected files with music");
        model("Compared.");
        mayRead(true);

        answer("confirm-conf-c1", "conf-c1", "ALLOW");

        ArgumentCaptor<ChatRequest> sent = ArgumentCaptor.forClass(ChatRequest.class);
        verify(clients, times(2)).send(any(), sent.capture());
        assertThat(sent.getValue().turns().toString()).contains("secret.txt");
    }

    /** Its history holds what was read: another service would receive it. */
    @Test
    void aChatStaysOnItsAiService() {
        model("Hello.");
        say("Hi");
        UUID first = aiService;
        aiService = UUID.fromString("44444444-4444-4444-4444-444444444444");

        List<AgUiEvent> events = say("And now?");

        // The web app names both services and can go back to the conversation's own.
        assertThat(events)
                .anySatisfy(event -> assertThat(event).isInstanceOfSatisfying(AgUiEvent.RunError.class, error -> {
                    assertThat(error.code()).isEqualTo("AiServiceChanged");
                    assertThat(error.metadata()).containsEntry("conversationAiServiceId", first.toString());
                }));
    }

    @Test
    void aChatStopsWhenItsAiServiceMovesToAnotherAddress() {
        model("Hello.");
        say("Hi");
        aiServiceUrl = URI.create("https://elsewhere.example");

        List<AgUiEvent> events = say("And now?");

        assertThat(events)
                .anySatisfy(event -> assertThat(event).isInstanceOfSatisfying(AgUiEvent.RunError.class, error -> {
                    assertThat(error.code()).isEqualTo("AiServiceChanged");
                    assertThat(error.message()).contains("now sends to another address");
                }));
    }

    @Test
    void aReadRunsAsACallerLimitedToReadingItsBucket() {
        model("", call("c1", "list_objects", "\"bucket\":\"photos\""));
        model("Three files.");

        say("What is here?");

        ArgumentCaptor<AssistantCaller> caller = ArgumentCaptor.forClass(AssistantCaller.class);
        verify(tools).run(caller.capture(), eq("list_objects"), any());
        assertThat(caller.getValue().filePermissions()).isEqualTo(BucketPermission.READING);
        assertThat(caller.getValue().scopes().grantFor(CONNECTION).scopes())
                .extracting(ShareScope::bucket)
                .containsExactly("photos");
    }

    // --- rule 2: ask once per request before anything that cannot be undone ------------------------

    @Test
    void aDeleteThatCannotBeUndoneAsks() {
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));

        assertThat(asked(say("Delete a.txt"))).isTrue();
        verify(tools, never()).run(any(), eq("delete_object"), any());
    }

    @Test
    void aDeleteVersioningCanUndoRunsWithoutAsking() {
        undoable(true);
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        model("Deleted.");

        assertThat(asked(say("Delete a.txt"))).isFalse();
        verify(tools).run(any(), eq("delete_object"), any());
    }

    @Test
    void newFilesAndMetadataNeverAsk() {
        model(
                "",
                call("c1", "write_object", "\"bucket\":\"photos\",\"key\":\"new.txt\",\"content\":\"x\""),
                call("c2", "set_object_metadata", "\"bucket\":\"photos\",\"key\":\"a.txt\",\"set\":{\"a\":\"b\"}"));
        model("Done.");

        assertThat(asked(say("Do both"))).isFalse();
    }

    // --- storage class --------------------------------------------------------------------------

    private static ToolCall storageClass(String id, String key, String storageClass) {
        return call(
                id,
                "set_storage_class",
                "\"bucket\":\"photos\",\"key\":\"" + key + "\",\"storageClass\":\"" + storageClass + "\"");
    }

    @Test
    void aStorageClassChangeAsksEvenWithVersioningOn() {
        undoable(true);
        model("", storageClass("c1", "a.raw", "GLACIER"), storageClass("c2", "b.raw", " GLACIER "));

        List<AgUiEvent> events = say("Archive the raw files");

        assertThat(asked(events)).isTrue();
        assertThat(questionsAsked().getLast()).isInstanceOfSatisfying(CardQuestion.ChangeStorageClass.class, change -> {
            assertThat(change.changes())
                    .extracting(CardQuestion.ClassChange::to)
                    .containsOnly("GLACIER");
            assertThat(change.keys()).containsExactly("a.raw", "b.raw");
        });
        verify(tools, never()).run(any(), eq("set_storage_class"), any());
    }

    /** Asked once per bucket per request, whatever the classes. */
    @Test
    void changesToDifferentClassesInOneBucketShareOneCard() {
        model("", storageClass("c1", "a.raw", "GLACIER"), storageClass("c2", "b.raw", "STANDARD_IA"));

        List<AgUiEvent> events = say("Archive a.raw, and make b.raw infrequent");

        assertThat(asked(events)).isTrue();
        assertThat(questionsAsked()).hasSize(1);
        assertThat(questionsAsked().getLast())
                .isInstanceOfSatisfying(
                        CardQuestion.ChangeStorageClass.class,
                        change -> assertThat(change.changes())
                                .extracting(CardQuestion.ClassChange::to)
                                .containsExactly("GLACIER", "STANDARD_IA"));
    }

    @Test
    void allowingAStorageClassCoversThatBucketUntilTheNextMessage() {
        model("", storageClass("c1", "a.raw", "GLACIER"));
        say("Archive a.raw, then b.raw");
        model("", storageClass("c2", "b.raw", "GLACIER"));
        model("", storageClass("c3", "c.raw", "STANDARD_IA"));
        model("Done.");

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isFalse();
        verify(tools, times(3)).run(any(), eq("set_storage_class"), any());

        model("", storageClass("c4", "d.raw", "GLACIER"));
        assertThat(asked(say("And d.raw"))).isTrue();
    }

    /** The current class is read for the file named, and the card carries it. */
    @Test
    void aStorageClassCardKnowsTheClassEachFileIsIn() {
        when(inspector.storageClassOf(any(), eq(CONNECTION), eq("photos"), eq("a.raw")))
                .thenReturn("STANDARD");
        model("", storageClass("c1", "a.raw", "GLACIER"));

        say("Archive a.raw");

        assertThat(questionsAsked().getLast())
                .isInstanceOfSatisfying(
                        CardQuestion.ChangeStorageClass.class,
                        change -> assertThat(change.changes())
                                .containsExactly(new CardQuestion.ClassChange("a.raw", "STANDARD", "GLACIER")));
        verify(inspector).storageClassOf(any(), eq(CONNECTION), eq("photos"), eq("a.raw"));
    }

    /** The tool writes nothing for a file already in the class: no card for it. */
    @Test
    void aFileAlreadyInTheClassRunsWithoutACard() {
        when(inspector.storageClassOf(any(), any(), any(), eq("a.raw"))).thenReturn("GLACIER");
        model("", storageClass("c1", "a.raw", "GLACIER"));
        model("Already there.");

        assertThat(asked(say("Archive a.raw"))).isFalse();
        verify(tools).run(any(), eq("set_storage_class"), any());
    }

    @Test
    void aDeniedStorageClassChangeDoesNotRun() {
        model("", storageClass("c1", "a.raw", "GLACIER"));
        say("Archive a.raw");
        model("Kept it.");

        answer("confirm-conf-c1", "conf-c1", "DENY");

        verify(tools, never()).run(any(), eq("set_storage_class"), any());
    }

    @Test
    void aStorageClassChangeWithNoKeyAsksNothing() {
        model("", storageClass("c1", "", "GLACIER"));
        model("Which file?");

        assertThat(asked(say("Archive it"))).isFalse();
    }

    @Test
    void aStorageClassTheToolWouldRefuseAsksNothing() {
        model("", storageClass("c1", "a.raw", "not a class"));
        model("That class does not exist.");

        assertThat(asked(say("Archive a.raw"))).isFalse();
        verify(tools).run(any(), eq("set_storage_class"), any());
    }

    // --- moves and unfinished uploads -----------------------------------------------------------

    private static final String MOVE_TO_ARCHIVE =
            "\"sourceBucket\":\"photos\",\"sourcePrefix\":\"2023/\",\"destinationBucket\":\"archive\","
                    + "\"destinationPrefix\":\"2023/\"";

    /** The tool refuses a move onto files already there: one that replaces nothing loses nothing. */
    @Test
    void aMoveThatReplacesNothingRunsWithoutACard() {
        undoable(false);
        model("", call("c1", "move_prefix", MOVE_TO_ARCHIVE));
        model("Moved.");

        assertThat(asked(say("Move 2023 to the archive"))).isFalse();
        verify(tools).run(any(), eq("move_prefix"), any());
        verify(inspector, never()).inspect(any(), any());
    }

    @Test
    void aMoveThatReplacesFilesAsks() {
        undoable(false);
        model("", call("c1", "move_prefix", MOVE_TO_ARCHIVE + ",\"overwrite\":true"));

        assertThat(asked(say("Move 2023 over the archive's copy"))).isTrue();
        assertThat(questionsAsked().getLast()).isInstanceOf(CardQuestion.LoseData.class);
    }

    /** A move still asks when it takes files out of a bucket the assistant may not read. */
    @Test
    void aMoveFromABucketTheAssistantMayNotReadStillAsks() {
        when(permissions.mayRead(any(), any(), any(), eq("photos"))).thenReturn(false);
        model("", call("c1", "move_prefix", MOVE_TO_ARCHIVE));

        assertThat(asked(say("Move 2023 to the archive"))).isTrue();
        assertThat(questionsAsked().getLast()).isInstanceOf(CardQuestion.CopyOut.class);
    }

    /** The tool would refuse after Allow: the card is never shown. */
    @Test
    void aMoveOntoFilesAlreadyThereIsRefusedBeforeItsCard() {
        when(permissions.mayRead(any(), any(), any(), eq("photos"))).thenReturn(false);
        when(inspector.occupiedDestination(any(), any())).thenReturn("2023/ in archive");
        model("", call("c1", "move_prefix", MOVE_TO_ARCHIVE));
        model("It is already there.");

        List<AgUiEvent> events = say("Move 2023 to the archive");

        assertThat(asked(events)).isFalse();
        assertThat(questionsAsked()).isEmpty();
        verify(tools, never()).run(any(), eq("move_prefix"), any());
        assertThat(events)
                .anySatisfy(event -> assertThat(event)
                        .isInstanceOfSatisfying(
                                AgUiEvent.ToolCallResult.class,
                                result -> assertThat(result.content()).contains("2023/ in archive")));
    }

    /** Without includeRecent the tool leaves alone any upload started in the last 24 hours. */
    @Test
    void discardingOldUnfinishedUploadsRunsWithoutACard() {
        model(
                "",
                call(
                        "c1",
                        "abort_unfinished_uploads",
                        "\"bucket\":\"photos\",\"uploads\":[{\"key\":\"a\",\"uploadId\":\"u\"}]"));
        model("Discarded.");

        assertThat(asked(say("Clean up old uploads"))).isFalse();
        verify(tools).run(any(), eq("abort_unfinished_uploads"), any());
    }

    @Test
    void discardingRecentUploadsToo() {
        model(
                "",
                call(
                        "c1",
                        "abort_unfinished_uploads",
                        "\"bucket\":\"photos\",\"uploads\":[{\"key\":\"a\",\"uploadId\":\"u\"}],\"includeRecent\":true"));

        assertThat(asked(say("Discard every unfinished upload, even today's"))).isTrue();
        verify(tools, never()).run(any(), eq("abort_unfinished_uploads"), any());
    }

    /** One upload named by its id may still be running: the tool has no 24-hour guard for it. */
    @Test
    void discardingOneRecentOrUndatedUploadByItsIdAsks() {
        model("", call("c1", "abort_multipart_upload", "\"bucket\":\"photos\",\"key\":\"a\",\"uploadId\":\"u\""));

        assertThat(asked(say("Cancel that upload"))).isTrue();
        verify(inspector).uploadStartedADayAgo(any(), eq(CONNECTION), eq("photos"), eq("a"), eq("u"));
    }

    /** Started a day ago or more: the upload abort_unfinished_uploads would discard without asking. */
    @Test
    void discardingOneOldUploadByItsIdRunsWithoutACard() {
        when(inspector.uploadStartedADayAgo(any(), eq(CONNECTION), eq("photos"), eq("a"), eq("u")))
                .thenReturn(true);
        model("", call("c1", "abort_multipart_upload", "\"bucket\":\"photos\",\"key\":\"a\",\"uploadId\":\"u\""));
        model("Discarded.");

        assertThat(asked(say("Cancel that old upload"))).isFalse();
        verify(tools).run(any(), eq("abort_multipart_upload"), any());
    }

    @Test
    void deletesOfOneKindInOneBucketShareOneCard() {
        List<ToolCall> deletes = new ArrayList<>();
        for (int month = 1; month <= 8; month++) {
            deletes.add(
                    call("d" + month, "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/" + month + "/\""));
        }
        model("", deletes.toArray(ToolCall[]::new));
        List<AgUiEvent> events = say("Delete eight months of logs");

        assertThat(questionsAsked().getLast()).isInstanceOfSatisfying(CardQuestion.LoseData.class, loss -> {
            assertThat(loss.calls()).isEqualTo(8);
            assertThat(loss.objects()).isEqualTo(8L);
        });
        model("Deleted.");

        List<AgUiEvent> answered = answer("confirm-conf-d1", "conf-d1", "ALLOW");

        assertThat(asked(answered)).isFalse();
        verify(tools, times(8)).run(any(), eq("delete_prefix"), any());
    }

    @Test
    void manyCallsUnderOneCardAreNotRefusedForTheCardLimit() {
        List<ToolCall> deletes = new ArrayList<>();
        for (int file = 1; file <= 25; file++) {
            deletes.add(call("d" + file, "delete_object", "\"bucket\":\"photos\",\"key\":\"f" + file + "\""));
        }
        model("", deletes.toArray(ToolCall[]::new));

        List<AgUiEvent> events = say("Delete 25 files");

        assertThat(questionsAsked().getLast())
                .isInstanceOfSatisfying(
                        CardQuestion.LoseData.class,
                        loss -> assertThat(loss.calls()).isEqualTo(25));
        assertThat(events).noneMatch(event -> event instanceof AgUiEvent.ToolCallResult);
    }

    @Test
    void allowingAChangeCoversTheSameKindInThoseBucketsUntilTheNextMessage() {
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        say("Delete a.txt and then b.txt");
        model("", call("c2", "delete_object", "\"bucket\":\"photos\",\"key\":\"b.txt\""));
        model("Both deleted.");

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isFalse();
        verify(tools, times(2)).run(any(), eq("delete_object"), any());

        model("", call("c3", "delete_object", "\"bucket\":\"photos\",\"key\":\"c.txt\""));
        assertThat(asked(say("Now c.txt"))).isTrue();
    }

    @Test
    void aFolderThatGrewAndIsThenDeclinedIsNotCoveredByTheEarlierAllow() {
        model("", call("c1", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\""));
        counts(new Count(5, null));
        say("Clear logs");
        counts(new Count(9, null));

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isTrue();
        model("", call("c2", "delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\""));
        model("Left it.");
        List<AgUiEvent> retried = answer("confirm-conf-c1", "conf-c1", "DENY");

        assertThat(asked(retried)).isTrue();
        verify(tools, never()).run(any(), eq("delete_prefix"), any());
    }

    @Test
    void anAllowedDeleteDoesNotCoverAnOverwrite() {
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        say("Delete a.txt and overwrite b.txt");
        model(
                "",
                call(
                        "c2",
                        "write_object",
                        "\"bucket\":\"photos\",\"key\":\"b.txt\",\"content\":\"x\",\"overwrite\":true"));

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isTrue();
        verify(tools, never()).run(any(), eq("write_object"), any());
    }

    @Test
    void denyingAChangeCardRefusesTheWholeBatch() {
        model(
                "",
                call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""),
                call("c2", "delete_object", "\"bucket\":\"photos\",\"key\":\"b.txt\""));
        say("Delete both");
        model("Kept them.");

        answer("confirm-conf-c1", "conf-c1", "DENY");

        verify(tools, never()).run(any(), anyString(), any());
    }

    // --- copies into another bucket -------------------------------------------------------------

    private static final String COPY_TO_SITE =
            "\"sourceBucket\":\"docs\",\"sourceKey\":\"a\",\"destinationBucket\":\"site\","
                    + "\"destinationKey\":\"a\"";

    @Test
    void aCopyIntoAPublicBucketAsks() {
        when(publicBuckets.exposure(any(), any(), eq("site"))).thenReturn(PublicBucketCheck.Exposure.PUBLIC);
        model("", call("c1", "copy_object", COPY_TO_SITE));

        assertThat(asked(say("Put a on the site"))).isTrue();
        assertThat(questionsAsked().getLast())
                .isInstanceOfSatisfying(
                        CardQuestion.CopyOut.class,
                        copy -> assertThat(copy.destinationExposure()).isEqualTo(PublicBucketCheck.Exposure.PUBLIC));
    }

    @Test
    void aCopyIntoABucketThatCouldNotBeCheckedAsks() {
        when(publicBuckets.exposure(any(), any(), eq("site"))).thenReturn(PublicBucketCheck.Exposure.UNKNOWN);
        model("", call("c1", "copy_object", COPY_TO_SITE));

        assertThat(asked(say("Put a on the site"))).isTrue();
    }

    @Test
    void aCopyBetweenBucketsItMayReadIntoAPrivateOneRuns() {
        model("", call("c1", "copy_object", COPY_TO_SITE));
        model("Copied.");

        assertThat(asked(say("Copy a over"))).isFalse();
        verify(tools).run(any(), eq("copy_object"), any());
    }

    /** Allow covers this copy, and copies between the same buckets in this request; it never opens the source. */
    @Test
    void allowingACopyCoversCopiesBetweenTheseBucketsButNotReadingTheSource() {
        when(permissions.mayRead(any(), any(), any(), eq("docs"))).thenReturn(false);
        model("", call("c1", "copy_object", COPY_TO_SITE));
        say("Copy a and b over");
        model(
                "",
                call(
                        "c2",
                        "copy_object",
                        "\"sourceBucket\":\"docs\",\"sourceKey\":\"b\",\"destinationBucket\":\"site\",\"destinationKey\":\"b\""));
        model("Both copied.");

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isFalse();
        verify(tools, times(2)).run(any(), eq("copy_object"), any());
        verify(permissions, never()).allowReading(any(), any(), any(), any());
    }

    /** An injected copy from another source must not ride on an Allow given to a different pair of buckets. */
    @Test
    void anAllowedCopyDoesNotCoverACopyFromAnotherSource() {
        when(publicBuckets.exposure(any(), any(), eq("site"))).thenReturn(PublicBucketCheck.Exposure.PUBLIC);
        model(
                "",
                call(
                        "c1",
                        "copy_object",
                        "\"sourceBucket\":\"staging\",\"sourceKey\":\"a\",\"destinationBucket\":\"site\",\"destinationKey\":\"a\""));
        say("Publish a from staging");
        model("", call("c2", "copy_object", COPY_TO_SITE));

        assertThat(asked(answer("confirm-conf-c1", "conf-c1", "ALLOW"))).isTrue();
        verify(tools).run(any(), eq("copy_object"), any());
    }

    /** Only an owner's bucket can be probed: a shared one counts as possibly public. */
    @Test
    void aCopyIntoASharedBucketAsks() {
        when(publicBuckets.exposure(any(), any(), eq("site"))).thenReturn(PublicBucketCheck.Exposure.UNKNOWN);
        model("", call("c1", "copy_object", COPY_TO_SITE));

        assertThat(asked(say("Copy a over"))).isTrue();
    }

    @Test
    void aChoiceTheCardDidNotOfferRefuses() {
        model("", call("c1", "delete_object", "\"bucket\":\"photos\",\"key\":\"a.txt\""));
        say("Delete a.txt");
        model("Kept.");

        answer("confirm-conf-c1", "conf-c1", "ALWAYS");

        verify(tools, never()).run(any(), eq("delete_object"), any());
    }
}
