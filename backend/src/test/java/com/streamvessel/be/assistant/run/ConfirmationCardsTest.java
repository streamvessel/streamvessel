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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** What each card says, and that names the user or the model chose never become card text. */
class ConfirmationCardsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final BucketVersioningService versioning = mock(BucketVersioningService.class);
    private final VersioningRequestService requests = mock(VersioningRequestService.class);
    private final ConfirmationCards cards = new ConfirmationCards(shares, versioning, requests);
    private final User user = new User();
    private final S3ConnectionEntity connection = new S3ConnectionEntity();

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
        return cards.card(user, classified, question, "Anthropic");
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
                        "Its file names and contents will be sent to Anthropic.",
                        "Kept until you take it back in settings.");
        assertThat(card.choices()).extracting(ConfirmChangeArgs.CardChoice::id).containsExactly("ALLOW", "DENY");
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

        assertThat(words(card.title())).isEqualTo("Copy files from private into photos?");
        assertThat(lines(card)).containsExactly("Once there, the assistant can read them and send them to Anthropic.");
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

        assertThat(lines(card)).containsExactly("public-site can be read by anyone on the internet.");
        assertThat(card.tone()).isEqualTo(CardTone.DANGER);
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

        assertThat(lines(card)).containsExactly("site may be open to anyone on the internet: it could not be checked.");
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

        assertThat(words(card.title())).isEqualTo("Delete 8 folders, 6,400 files in photos?");
        assertThat(lines(card)).containsExactly("Versioning is off: this cannot be undone.");
        assertThat(card.facts()).extracting(ConfirmChangeArgs.CardFact::value).containsExactly("12.8 GB");
        assertThat(card.list().items()).hasSize(8);
        assertThat(card.offers())
                .extracting(ConfirmChangeArgs.CardOffer::type)
                .containsExactly(OfferType.TURN_ON_VERSIONING);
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
    void anOverwritingCopySaysWhatReplacesTheFiles() {
        ConfirmChangeArgs card = loss(
                "copy_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\","
                        + "\"destinationKey\":\"b\",\"overwrite\":true",
                new Count(1, null));

        assertThat(words(card.title())).isEqualTo("Replace 1 file in photos?");
        assertThat(lines(card)).contains("Files already there are replaced by copies from photos.");
    }

    @Test
    void aShareRecipientIsOfferedToAskTheOwner() {
        owned(false);
        when(requests.offered(any(), any())).thenReturn(true);
        when(requests.ownerName(any())).thenReturn("Dana");

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"", new Count(1, null));

        assertThat(card.offers()).extracting(ConfirmChangeArgs.CardOffer::type).containsExactly(OfferType.ASK_OWNER);
        assertThat(lines(card)).contains("This connection belongs to Dana.");
    }

    @Test
    void aRefusedVersioningReadSaysItCouldNotBeCheckedAndOffersNothing() {
        when(versioning.read(any(), eq("vault")))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        when(requests.offered(any(), any())).thenReturn(true);

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"", new Count(1, null));

        assertThat(lines(card)).containsExactly("Versioning could not be checked: this may not be undoable.");
        assertThat(card.offers()).isNull();
    }

    @Test
    void aStorageWithoutVersioningSaysSoAndOffersNoTurnOn() {
        when(versioning.read(any(), eq("vault"))).thenReturn(new BucketVersioningDto(BucketVersioning.NOT_SUPPORTED));

        ConfirmChangeArgs card = loss("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"", new Count(1, null));

        assertThat(lines(card)).containsExactly("This storage has no versioning: this cannot be undone.");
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
    void aStorageClassCardNamesTheClassAndWhatItCanCost() {
        ConfirmChangeArgs card = card(
                classified("set_storage_class", "\"bucket\":\"photos\",\"key\":\"a.raw\",\"storageClass\":\"GLACIER\""),
                new CardQuestion.ChangeStorageClass(CONNECTION, "photos", "GLACIER", List.of("a.raw", "b.raw")));

        assertThat(card.kind()).isEqualTo(CardKind.STORAGE_CLASS);
        assertThat(words(card.title())).isEqualTo("Change the storage class of 2 files in photos to GLACIER?");
        assertThat(card.title()).anyMatch(part -> "GLACIER".equals(part.value()));
        assertThat(lines(card))
                .containsExactly("They must be restored before they can be opened, which takes hours and costs money.");
        assertThat(card.list().items()).extracting(CardText::value).containsExactly("a.raw", "b.raw");
        assertThat(card.choices())
                .extracting(ConfirmChangeArgs.CardChoice::label)
                .containsExactly("Change", "Don't change");
        assertThat(card.offers()).isNull();
    }

    @Test
    void aStorageClassCardToANonArchiveClassSaysWhatItCanCost() {
        ConfirmChangeArgs card = card(
                classified(
                        "set_storage_class",
                        "\"bucket\":\"photos\",\"key\":\"a.raw\",\"storageClass\":\"STANDARD_IA\""),
                new CardQuestion.ChangeStorageClass(CONNECTION, "photos", "STANDARD_IA", List.of("a.raw")));

        assertThat(words(card.title())).isEqualTo("Change the storage class of 1 file in photos to STANDARD_IA?");
        assertThat(lines(card)).containsExactly("Reading it back, or moving it again early, can cost money.");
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

    /** The source loses the file: both buckets need versioning on. */
    @Test
    void aMoveCanBeUndoneOnlyWithVersioningOnInBothBuckets() {
        String move = "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\","
                + "\"destinationKey\":\"a\"";

        assertThat(cards.undoable(user, classified("move_object", move))).isFalse();
    }

    /** Unfinished uploads are not versioned. */
    @Test
    void discardingUnfinishedUploadsCanNeverBeUndone() {
        assertThat(cards.undoable(
                        user, classified("abort_unfinished_uploads", "\"bucket\":\"archive\",\"uploads\":[]")))
                .isFalse();
    }
}
