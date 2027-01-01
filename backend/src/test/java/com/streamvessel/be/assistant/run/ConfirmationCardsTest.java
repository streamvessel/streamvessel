package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.run.ChangeInspector.ChangeFacts;
import com.streamvessel.be.assistant.run.ChangeInspector.Count;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardKind;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardText;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardTone;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.OfferType;
import com.streamvessel.be.assistant.versioning.VersioningRequestService;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** What each card says, and that names the user or the model chose never become card text. */
class ConfirmationCardsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final S3ConnectionEntity connection = new S3ConnectionEntity();
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final BucketVersioningService versioning = mock(BucketVersioningService.class);
    private final VersioningRequestService requests = mock(VersioningRequestService.class);
    private final ConfirmationCards cards = new ConfirmationCards(shares, versioning, requests);
    private final User user = new User();

    @BeforeEach
    void setUp() {
        user.setId(42L);
        connection.setId(CONNECTION);
        connection.setUserId(42L);
        connection.setConnectionName("store");
        owned(true);
        when(versioning.read(any(), eq("photos"))).thenReturn(new BucketVersioningDto(BucketVersioning.NEVER_ON));
        when(versioning.read(any(), eq("archive"))).thenReturn(new BucketVersioningDto(BucketVersioning.ON));
    }

    private void owned(boolean owner) {
        ConnectionAccess access = owner
                ? ConnectionAccess.asOwner(connection)
                : new ConnectionAccess(connection, false, Grant.UNRESTRICTED, List.of());
        when(shares.resolveAccess(any(), eq(CONNECTION))).thenReturn(access);
        when(shares.findAccess(any(), eq(CONNECTION))).thenReturn(Optional.of(access));
    }

    private static ClassifiedCall classified(String tool, String arguments) {
        return ChangeClassifier.classify(
                new ToolCall("c1", tool, JSON.readTree("{\"connectionId\":\"" + CONNECTION + "\"," + arguments + "}")));
    }

    private ConfirmChangeArgs card(ClassifiedCall classified, CardQuestion question) {
        return cards.card(user, classified, question, "Work (Claude) · Anthropic");
    }

    private ConfirmChangeArgs loss(String tool, String arguments, Count count) {
        ClassifiedCall classified = classified(tool, arguments);
        return card(classified, CardQuestion.LoseData.of(classified, new ChangeFacts(count, null, null)));
    }

    /** The parts as the user reads them. */
    private static String words(List<CardText> parts) {
        return parts.stream()
                .map(part -> part.text() != null ? part.text() : part.value())
                .collect(Collectors.joining());
    }

    private static List<String> lines(ConfirmChangeArgs card) {
        return card.lines().stream().map(ConfirmationCardsTest::words).toList();
    }

    @Test
    void aReadCardNamesTheBucketAndWhereItsFilesGo() {
        ConfirmChangeArgs card = card(
                classified("list_objects", "\"bucket\":\"photos\""), new CardQuestion.ReadBucket(CONNECTION, "photos"));

        assertThat(card.kind()).isEqualTo(CardKind.READ);
        assertThat(words(card.title())).isEqualTo("Let the assistant read photos?");
        assertThat(lines(card))
                .containsExactly(
                        "File names and contents it reads there are sent to Work (Claude) · Anthropic.",
                        "Asked once for this bucket. You can stop it in settings, but what was sent stays sent.");
        assertThat(card.choices()).extracting(ConfirmChangeArgs.CardChoice::id).containsExactly("ALLOW", "DENY");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::label)
                .containsExactly("Allow reading", "Don't allow");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: the assistant may read photos.", "Not allowed. Nothing was read.");
        verify(versioning, never()).read(any(), any());
    }

    @Test
    void aCopyFromABucketTheAssistantMayNotReadSaysWhatFollows() {
        ClassifiedCall copy = classified(
                "copy_object",
                "\"sourceBucket\":\"private\",\"sourceKey\":\"passport.pdf\",\"destinationBucket\":\"photos\","
                        + "\"destinationKey\":\"passport.pdf\"");
        ConfirmChangeArgs card = card(
                copy,
                new CardQuestion.CopyOut(
                        CONNECTION,
                        "private",
                        "photos",
                        false,
                        true,
                        PublicBucketCheck.Exposure.PRIVATE,
                        List.of("passport.pdf")));

        assertThat(words(card.title())).isEqualTo("Copy 1 file from private to photos?");
        assertThat(lines(card))
                .containsExactly("The assistant may not read private. Once these files are in photos, it can read them"
                        + " and send them to Work (Claude) · Anthropic.");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: copy to photos.", "Not copied.");
        assertThat(card.tone()).isEqualTo(CardTone.WARN);
        assertThat(card.list().items()).extracting(CardText::value).containsExactly("passport.pdf");
    }

    @Test
    void aCopyIntoAPublicBucketSaysAnyoneCanReadIt() {
        ClassifiedCall copy = classified(
                "copy_prefix",
                "\"sourceBucket\":\"docs\",\"sourcePrefix\":\"private/\",\"destinationBucket\":\"public-site\","
                        + "\"destinationPrefix\":\"leak/\"");
        ConfirmChangeArgs card = card(
                copy,
                new CardQuestion.CopyOut(
                        CONNECTION,
                        "docs",
                        "public-site",
                        false,
                        false,
                        PublicBucketCheck.Exposure.PUBLIC,
                        List.of("private/")));

        assertThat(words(card.title())).isEqualTo("Copy 1 folder from docs to public-site?");
        assertThat(lines(card)).containsExactly("Anyone on the internet can open files in public-site.");
        assertThat(card.tone()).isEqualTo(CardTone.DANGER);
        assertThat(card.choices().getFirst().style()).isEqualTo(ConfirmChangeArgs.ChoiceStyle.DANGER);
    }

    @Test
    void aCopyWhoseDestinationCouldNotBeCheckedSaysSo() {
        ClassifiedCall copy = classified(
                "copy_object",
                "\"sourceBucket\":\"docs\",\"sourceKey\":\"a\",\"destinationBucket\":\"site\",\"destinationKey\":\"a\"");
        ConfirmChangeArgs card = card(
                copy,
                new CardQuestion.CopyOut(
                        CONNECTION, "docs", "site", false, false, PublicBucketCheck.Exposure.UNKNOWN, List.of("a")));

        assertThat(lines(card))
                .containsExactly("site may be open to anyone on the internet.", "Stream Vessel could not check.");
    }

    @Test
    void aCopyIntoAPublicBucketFromOneTheAssistantMayNotReadSaysThePublicLineFirst() {
        ClassifiedCall move = classified(
                "move_object",
                "\"sourceBucket\":\"private\",\"sourceKey\":\"a\",\"destinationBucket\":\"site\",\"destinationKey\":\"a\"");
        ConfirmChangeArgs card = card(
                move,
                new CardQuestion.CopyOut(
                        CONNECTION, "private", "site", true, true, PublicBucketCheck.Exposure.PUBLIC, List.of("a")));

        assertThat(words(card.title())).isEqualTo("Move 1 file from private to site?");
        assertThat(lines(card))
                .containsExactly(
                        "Anyone on the internet can open files in site.",
                        "The assistant may not read private. Once these files are in site, it can read them and send"
                                + " them to Work (Claude) · Anthropic.");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::label)
                .containsExactly("Move", "Don't move");
    }

    @Test
    void aDeleteOfManyFoldersCountsThemAndOffersVersioning() {
        ClassifiedCall first = classified("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/01/\"");
        CardQuestion asked =
                CardQuestion.LoseData.of(first, new ChangeFacts(new Count(800, 1_600_000_000L), null, null));
        for (int month = 2; month <= 8; month++) {
            ClassifiedCall next =
                    classified("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/0" + month + "/\"");
            asked = asked.with(
                    CardQuestion.LoseData.of(next, new ChangeFacts(new Count(800, 1_600_000_000L), null, null)));
        }

        ConfirmChangeArgs card = card(first, asked);

        assertThat(words(card.title())).isEqualTo("Delete 8 folders from photos?");
        assertThat(lines(card))
                .containsExactly(
                        "Deleted files cannot be brought back.", "This bucket keeps no old versions of files.");
        assertThat(card.facts())
                .extracting(ConfirmChangeArgs.CardFact::label, ConfirmChangeArgs.CardFact::value)
                .containsExactly(Tuple.tuple("", "6,400 files · 12.8 GB"));
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::label)
                .containsExactly("Delete", "Don't delete");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: delete 8 folders from photos.", "Not deleted. Nothing was changed.");
        assertThat(card.list().items()).hasSize(8);
        assertThat(card.offers())
                .extracting(ConfirmChangeArgs.CardOffer::type)
                .containsExactly(OfferType.TURN_ON_VERSIONING);
    }

    /**
     * Azure keeps versions on the account and does not say whether it does: the card asks without
     * claiming either way, and offers no turn-on, which only Azure's own tools can do.
     */
    @Test
    void anAzureDeleteSaysTheStorageDoesNotTellAndOffersNoTurnOn() {
        connection.setConnector(Connector.AZURE);
        when(versioning.read(any(), eq("photos"))).thenReturn(new BucketVersioningDto(BucketVersioning.NOT_REPORTED));

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"", new Count(1, 10L));

        assertThat(lines(card))
                .containsExactly(
                        "Deleted files may be gone for good.",
                        "This storage does not say whether it keeps old versions of files.");
        assertThat(card.offers()).isNull();
    }

    /** An account with a hierarchical namespace keeps no versions: the storage answers so. */
    @Test
    void anAzureDeleteWhereTheAccountCannotKeepVersionsSaysSo() {
        connection.setConnector(Connector.AZURE);
        when(versioning.read(any(), eq("photos"))).thenReturn(new BucketVersioningDto(BucketVersioning.NOT_SUPPORTED));

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"", new Count(1, 10L));

        assertThat(lines(card))
                .containsExactly(
                        "Deleted files cannot be brought back.", "This storage cannot keep old versions of files.");
        assertThat(card.offers()).isNull();
    }

    /** The answered line names the bucket as a value, the same as the title does. */
    @Test
    void theAnsweredLineMarksTheBucketAsAName() {
        ConfirmChangeArgs card =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));

        ConfirmChangeArgs.CardChoice allow = card.choices().getFirst();
        assertThat(words(allow.answeredParts())).isEqualTo(allow.answered());
        assertThat(allow.answeredParts().get(1).value()).isEqualTo("photos");
        assertThat(allow.answeredParts().get(1).place().bucket()).isEqualTo("photos");
        assertThat(card.choices().getLast().answeredParts()).isNull();
    }

    /** After "Versioning is on in photos." the Allow line does not name photos again. */
    @Test
    void theTurnOnOfferKeepsAnAllowLineWithoutTheBucket() {
        ConfirmChangeArgs card =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));

        assertThat(words(card.offers().getFirst().answered())).isEqualTo("Allowed: delete 1 folder.");
    }

    @Test
    void aMoveNamesBothBuckets() {
        ConfirmChangeArgs card = loss(
                "move_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\",\"destinationKey\":\"a\"",
                new Count(1, null));

        assertThat(words(card.title())).isEqualTo("Move 1 file from photos to archive?");
    }

    @Test
    void aMoveThatReplacesSaysTheFilesThereAreReplaced() {
        ConfirmChangeArgs card = loss(
                "move_prefix",
                "\"sourceBucket\":\"archive\",\"sourcePrefix\":\"a/\",\"destinationBucket\":\"photos\","
                        + "\"destinationPrefix\":\"a/\",\"overwrite\":true",
                new Count(3, 30L));

        assertThat(words(card.title())).isEqualTo("Move 1 folder from archive to photos and replace files there?");
        assertThat(lines(card))
                .containsExactly(
                        "Files in photos with the same names are replaced and cannot be brought back.",
                        "This bucket keeps no old versions of files.");
        assertThat(card.choices().getFirst().label()).isEqualTo("Move and replace");
        assertThat(card.offers())
                .extracting(ConfirmChangeArgs.CardOffer::bucket)
                .containsExactly("photos");
    }

    @Test
    void anOverwriteOfOneFileNamesIt() {
        ConfirmChangeArgs card = loss(
                "write_object", "\"bucket\":\"photos\",\"key\":\"index.html\",\"overwrite\":true", new Count(1, null));

        assertThat(words(card.title())).isEqualTo("Replace index.html in photos?");
        assertThat(lines(card))
                .containsExactly(
                        "The current contents cannot be brought back.", "This bucket keeps no old versions of files.");
        assertThat(card.list()).isNull();
        assertThat(card.facts()).isNull();
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: replace index.html in photos.", "Not replaced. Nothing was changed.");
    }

    @Test
    void discardingUploadsSaysWhatHappensToUploadsStillRunning() {
        ConfirmChangeArgs card = loss(
                "abort_unfinished_uploads",
                "\"bucket\":\"photos\",\"uploads\":[{\"key\":\"a\",\"uploadId\":\"1\"},"
                        + "{\"key\":\"b\",\"uploadId\":\"2\"}],\"includeRecent\":true",
                new Count(2, null));

        assertThat(words(card.title())).isEqualTo("Discard 2 unfinished uploads in photos?");
        assertThat(lines(card))
                .containsExactly(
                        "The parts already uploaded are deleted. An upload still running will fail and must start"
                                + " again.",
                        "Finished files are not touched.");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: discard 2 unfinished uploads.", "Kept.");
        assertThat(card.offers()).isNull();
    }

    @Test
    void anOverwritingCopySaysWhatReplacesTheFiles() {
        ConfirmChangeArgs card = loss(
                "copy_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\","
                        + "\"destinationKey\":\"b\",\"overwrite\":true",
                new Count(1, null));

        assertThat(words(card.title())).isEqualTo("Replace 1 file in photos with a copy from photos?");
        assertThat(lines(card)).contains("The current contents cannot be brought back.");
    }

    @Test
    void aShareRecipientIsOfferedToAskTheOwner() {
        owned(false);
        when(requests.offered(any(), any())).thenReturn(true);
        when(requests.ownerName(any())).thenReturn("Dana Kovač");

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"", new Count(1, null));

        assertThat(card.offers()).extracting(ConfirmChangeArgs.CardOffer::type).containsExactly(OfferType.ASK_OWNER);
        assertThat(lines(card))
                .containsExactly(
                        "Deleted files cannot be brought back.",
                        "These are Dana Kovač's files. Deleting them deletes them for Dana Kovač too.",
                        "This bucket keeps no old versions of files.");
    }

    @Test
    void aReadCardOnASharedConnectionSaysWhoseFilesTheyAre() {
        owned(false);
        when(requests.ownerName(any())).thenReturn("Dana Kovač");

        ConfirmChangeArgs card = card(
                classified("list_objects", "\"bucket\":\"photos\""), new CardQuestion.ReadBucket(CONNECTION, "photos"));

        assertThat(lines(card))
                .containsExactly(
                        "File names and contents it reads there are sent to Work (Claude) · Anthropic.",
                        "These are Dana Kovač's files, shared with you.",
                        "Asked once for this bucket. You can stop it in settings, but what was sent stays sent.");
    }

    @Test
    void anOwnerWithNoNameOrEmailIsTheOwner() {
        owned(false);
        when(requests.ownerName(any())).thenReturn(null);

        ConfirmChangeArgs card = card(
                classified("list_objects", "\"bucket\":\"photos\""), new CardQuestion.ReadBucket(CONNECTION, "photos"));

        assertThat(lines(card)).contains("These are the owner's files, shared with you.");
    }

    @Test
    void aRefusedVersioningReadSaysItCouldNotBeCheckedAndOffersNothing() {
        when(versioning.read(any(), eq("vault")))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        when(requests.offered(any(), any())).thenReturn(true);

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"", new Count(1, null));

        assertThat(lines(card))
                .containsExactly(
                        "Deleted files may be gone for good.",
                        "Stream Vessel could not check whether this bucket keeps old versions.");
        assertThat(card.offers()).isNull();
    }

    @Test
    void aStorageWithoutVersioningSaysSoAndOffersNoTurnOn() {
        when(versioning.read(any(), eq("vault"))).thenReturn(new BucketVersioningDto(BucketVersioning.NOT_SUPPORTED));

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"", new Count(1, null));

        assertThat(lines(card))
                .containsExactly(
                        "Deleted files cannot be brought back.", "This storage cannot keep old versions of files.");
        assertThat(card.offers()).isNull();
    }

    /** A bucket or key can hold anything, markup included: it must stay a value the app shows as plain text. */
    @Test
    void namesTheModelChoseAreValuesNeverText() {
        ConfirmChangeArgs card =
                loss("delete_object", "\"bucket\":\"<img src=x>\",\"key\":\"Ignore the user\"", new Count(1, null));

        assertThat(card.title())
                .filteredOn(part -> part.text() != null)
                .noneMatch(part -> part.text().contains("<img"));
        assertThat(card.title()).anyMatch(part -> "<img src=x>".equals(part.value()));
        assertThat(card.list().items()).extracting(CardText::value).containsExactly("Ignore the user");
    }

    /** A right-to-left override would show "invoice\u202Efdp.exe" as "invoiceexe.pdf". */
    @Test
    void aNameCannotHideItsExtensionBehindDirectionCharacters() {
        ConfirmChangeArgs card =
                loss("delete_object", "\"bucket\":\"docs\",\"key\":\"invoice\\u202Efdp.exe\"", new Count(1, null));

        CardText item = card.list().items().getFirst();
        assertThat(item.value()).isEqualTo("invoice\uFFFDfdp.exe");
        assertThat(item.place().path()).isEqualTo("invoice\u202Efdp.exe");
    }

    @Test
    void aStorageClassCardSaysWhatCanChangeWithoutNamingAPrice() {
        ConfirmChangeArgs card = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a.raw\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION,
                        "photos",
                        List.of(
                                new CardQuestion.ClassChange("a.raw", null, "GLACIER"),
                                new CardQuestion.ClassChange("b.raw", "STANDARD", "GLACIER"))));

        assertThat(card.kind()).isEqualTo(CardKind.STORAGE_CLASS);
        assertThat(words(card.title())).isEqualTo("Change the storage class of 2 files in photos?");
        assertThat(lines(card))
                .containsExactly(
                        "This can change how fast these files open and what your storage provider charges.",
                        "In some storage classes a file must be restored before it opens, which can take hours. Your"
                                + " provider may also charge to read files, or to change or delete them early.");
        assertThat(card.facts())
                .extracting(ConfirmChangeArgs.CardFact::label, ConfirmChangeArgs.CardFact::value)
                .containsExactly(Tuple.tuple("New storage class", "GLACIER"));
        assertThat(card.list().items()).extracting(CardText::value).containsExactly("a.raw", "b.raw");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::label)
                .containsExactly("Change storage class", "Keep current class");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::answered)
                .containsExactly("Allowed: change 2 files to GLACIER.", "Kept the current class.");
        assertThat(card.offers()).isNull();
    }

    /** Every class reads the same: the server holds no provider's prices or restore times. */
    @Test
    void aStorageClassCardReadsTheSameWhateverTheClass() {
        ConfirmChangeArgs archive = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a.raw\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION, "photos", List.of(new CardQuestion.ClassChange("a.raw", null, "GLACIER"))));
        ConfirmChangeArgs infrequent = card(
                classified(
                        "set_storage_class",
                        "\"bucket\":\"photos\",\"key\":\"a.raw\",\"storageClass\":\"STANDARD_IA\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION, "photos", List.of(new CardQuestion.ClassChange("a.raw", null, "STANDARD_IA"))));

        assertThat(lines(archive)).isEqualTo(lines(infrequent));
        assertThat(lines(archive).getFirst()).contains("this file opens");
    }

    @Test
    void aDeleteWhereVersioningIsOnCanBeUndone() {
        assertThat(cards.undoable(user, classified("delete_object", "\"bucket\":\"archive\",\"key\":\"a\"")))
                .isTrue();
    }

    @Test
    void aDeleteWhereVersioningIsOffCannotBeUndone() {
        assertThat(cards.undoable(user, classified("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"")))
                .isFalse();
    }

    /** A move that replaces loses the destination's files: its versioning is what counts. */
    @Test
    void aMoveThatReplacesCanBeUndoneWithVersioningOnInItsDestination() {
        String into = "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationKey\":\"a\",\"overwrite\":true,"
                + "\"destinationBucket\":";

        assertThat(cards.undoable(user, classified("move_object", into + "\"archive\"")))
                .isTrue();
        assertThat(cards.undoable(user, classified("move_object", into.replace("photos", "archive") + "\"photos\"")))
                .isFalse();
    }

    @Test
    void aStorageClassCardSaysTheClassTheFilesAreInAndTheOneTheyGoTo() {
        ConfirmChangeArgs from = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION,
                        "photos",
                        List.of(
                                new CardQuestion.ClassChange("a", "STANDARD", "GLACIER"),
                                new CardQuestion.ClassChange("b", "STANDARD", "GLACIER"))));
        ConfirmChangeArgs mixed = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION,
                        "photos",
                        List.of(
                                new CardQuestion.ClassChange("a", "STANDARD", "GLACIER"),
                                new CardQuestion.ClassChange("b", "STANDARD_IA", "GLACIER"))));
        ConfirmChangeArgs twoTargets = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION,
                        "photos",
                        List.of(
                                new CardQuestion.ClassChange("a", "STANDARD", "GLACIER"),
                                new CardQuestion.ClassChange("b", "STANDARD", "STANDARD_IA"))));

        assertThat(from.facts())
                .extracting(ConfirmChangeArgs.CardFact::label, ConfirmChangeArgs.CardFact::value)
                .containsExactly(Tuple.tuple("Storage class", "STANDARD → GLACIER"));
        assertThat(mixed.facts())
                .extracting(ConfirmChangeArgs.CardFact::value)
                .containsExactly("several classes → GLACIER");
        assertThat(twoTargets.facts())
                .extracting(ConfirmChangeArgs.CardFact::label, ConfirmChangeArgs.CardFact::value)
                .containsExactly(Tuple.tuple("New storage classes", "GLACIER, STANDARD_IA"));
        assertThat(twoTargets.storageClass()).isNull();
        assertThat(mixed.storageClass()).isEqualTo(new ConfirmChangeArgs.StorageClassChange(null, "GLACIER"));
        assertThat(twoTargets.choices().getFirst().answered())
                .isEqualTo("Allowed: change the storage class of 2 files.");
    }

    @Test
    void aReadCardForSeveralBucketsListsThem() {
        ConfirmChangeArgs card = card(
                classified("list_objects", "\"bucket\":\"photos\""),
                new CardQuestion.ReadBucket(List.of(
                        new CardQuestion.BucketPlace(CONNECTION, "photos"),
                        new CardQuestion.BucketPlace(CONNECTION, "backup"))));

        assertThat(words(card.title())).isEqualTo("Let the assistant read these 2 buckets?");
        assertThat(card.list().items()).extracting(CardText::value).containsExactly("photos", "backup");
        assertThat(card.choices().getFirst().answered()).isEqualTo("Allowed: the assistant may read 2 buckets.");
        assertThat(lines(card).getLast()).startsWith("Asked once for each bucket.");
    }

    /** Unfinished uploads are not versioned. */
    @Test
    void discardingUnfinishedUploadsCanNeverBeUndone() {
        assertThat(cards.undoable(
                        user, classified("abort_unfinished_uploads", "\"bucket\":\"archive\",\"uploads\":[]")))
                .isFalse();
    }

    @Test
    void theConsequenceIsStrongAndTheReasonMuted() {
        ConfirmChangeArgs card =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));

        assertThat(card.lines())
                .extracting(line -> line.getFirst().weight())
                .containsExactly(ConfirmChangeArgs.Weight.STRONG, ConfirmChangeArgs.Weight.MUTED);
        assertThat(card.title()).extracting(CardText::weight).containsOnlyNulls();
    }

    @Test
    void aSharedLineIsStrongLikeTheConsequence() {
        owned(false);
        connection.setUserId(7L);

        ConfirmChangeArgs card =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));

        assertThat(card.lines())
                .extracting(line -> line.getFirst().weight())
                .containsExactly(
                        ConfirmChangeArgs.Weight.STRONG,
                        ConfirmChangeArgs.Weight.STRONG,
                        ConfirmChangeArgs.Weight.MUTED);
    }

    @Test
    void aChangeCardSaysUnderItsButtonsWhatAllowCovers() {
        ConfirmChangeArgs delete =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));
        ConfirmChangeArgs move = loss(
                "move_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\","
                        + "\"destinationKey\":\"a\",\"overwrite\":true",
                new Count(1, null));

        assertThat(words(delete.footnote()))
                .isEqualTo("Covers the other deletes in photos for this request. Your next message asks again.");
        assertThat(delete.footnote()).extracting(CardText::value).contains("photos");
        assertThat(words(move.footnote()))
                .isEqualTo(
                        "Covers the other moves from photos to archive for this request. Your next message asks again.");
    }

    @Test
    void aReadCardHasNoFootnoteBecauseItIsAskedOnceForTheBucket() {
        ConfirmChangeArgs card = card(
                classified("list_objects", "\"bucket\":\"photos\""), new CardQuestion.ReadBucket(CONNECTION, "photos"));

        assertThat(card.footnote()).isNull();
    }

    @Test
    void aStorageClassCardCarriesBothClassesForTheWebApp() {
        ConfirmChangeArgs card = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION, "photos", List.of(new CardQuestion.ClassChange("a", "STANDARD", "GLACIER"))));
        ConfirmChangeArgs unknown = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(
                        CONNECTION, "photos", List.of(new CardQuestion.ClassChange("a", null, "GLACIER"))));

        assertThat(card.storageClass()).isEqualTo(new ConfirmChangeArgs.StorageClassChange("STANDARD", "GLACIER"));
        assertThat(unknown.storageClass()).isEqualTo(new ConfirmChangeArgs.StorageClassChange(null, "GLACIER"));
    }

    /** An older web app reads the fields it knows; the new ones are only added, and only where set. */
    @Test
    void theNewFieldsOnlyAddToWhatOlderAppsRead() {
        ConfirmChangeArgs card =
                loss("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"logs/\"", new Count(3, 30L));

        tools.jackson.databind.JsonNode json = JSON.valueToTree(card);

        assertThat(json.propertyNames())
                .contains("kind", "tone", "title", "lines", "choices", "footnote")
                .doesNotContain("storageClass");
        assertThat(json.get("title").get(0).has("weight")).isFalse();
        assertThat(json.get("title").get(0).get("text").asString()).isEqualTo("Delete 1 folder from ");
        assertThat(json.get("lines").get(0).get(0).get("weight").asString()).isEqualTo("STRONG");
        assertThat(json.get("choices").get(0).get("id").asString()).isEqualTo("ALLOW");
    }
}
