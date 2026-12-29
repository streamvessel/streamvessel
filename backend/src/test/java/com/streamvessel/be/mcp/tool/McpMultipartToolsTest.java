package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.PresignedPartDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpAbortOutcome;
import com.streamvessel.be.mcp.dto.McpCompletedPart;
import com.streamvessel.be.mcp.dto.McpUnfinishedUpload;
import com.streamvessel.be.mcp.dto.McpUploadRef;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.MultipartUploadSummary;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.core.context.SecurityContextHolder;

/** The refusals and the sizing on the multipart path; the round trip itself is an e2e concern. */
class McpMultipartToolsTest {

    private final S3Service s3Service = mock(S3Service.class);
    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    private final McpMultipartTools tools = toolsWith(McpTestProperties.defaults());
    private final UUID connectionId = UUID.randomUUID();

    /** A real part MD5 and the ETag S3 derives from it. */
    private static final String PART_ONE = "5d41402abc4b2a76b9719d911017c592";

    /** Fixed so an age in days is a fact of the fixture, not of the wall clock. */
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-09-21T12:00:00Z"), ZoneOffset.UTC);

    private McpMultipartTools toolsWith(McpProperties properties) {
        return new McpMultipartTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider),
                s3Service,
                properties,
                CLOCK);
    }

    @BeforeEach
    void setUp() {
        McpTestAccess.asOwner(userService, connectionShareService, 1L, connection);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenReturn(gateway);
        McpTestSecurityContext.authenticate(1L, McpScope.WRITE);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    /**
     * Each call also passes arguments the tool would refuse, so this pins the ordering rather than
     * just the refusal: authorize() re-checks the tier, so dropping the top-level gate would still
     * say "WRITE" - but only after the argument complaint had won.
     */
    @Test
    void theTierIsRefusedBeforeAnyArgumentIsValidated() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);

        assertThatThrownBy(() -> tools.startMultipartUpload(
                        connectionId, "b", "big.bin", null, null, null, null, null, Map.of("not a token", "x"), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files")
                .hasMessageNotContaining("cannot be stored");
        assertThatThrownBy(() -> tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(0), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files")
                .hasMessageNotContaining("between 1 and");
        assertThatThrownBy(() -> tools.completeMultipartUpload(
                        connectionId, "b", "big.bin", "u", List.of(new McpCompletedPart(1, " ")), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files")
                .hasMessageNotContaining("eTag");
        assertThatThrownBy(() -> tools.abortMultipartUpload(connectionId, "b", "big.bin", " "))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files")
                .hasMessageNotContaining("uploadId");

        verify(s3Service, never()).createMultipartUpload(any(), any(), any(), any());
    }

    /** These fields are the whole reason start answers a record: they are how a caller decides how
     *  to split the file, and reporting the wrong constant compiles cleanly. */
    @Test
    void startingReportsTheCeilingsThatDecideHowTheFileIsSplit() {
        McpMultipartTools cappedAt2 = toolsWith(McpTestProperties.multipartMaxPartsPerCall(2));
        when(s3Service.createMultipartUpload(any(), any(), any(), any())).thenReturn("upload-1");

        var started =
                cappedAt2.startMultipartUpload(connectionId, "b", "big.bin", null, null, null, null, null, null, null);

        assertThat(started.minimumPartBytes()).isEqualTo(5L * 1024 * 1024);
        assertThat(started.maxParts()).isEqualTo(10_000);
        assertThat(started.maxPartsPerCall())
                .as("from the configured ceiling, not a constant that happens to match")
                .isEqualTo(2);
        assertThat(started.note()).contains("48 GiB");
    }

    /** Keys that expire sooner cap every part URL, each signed for the lifetime reported. */
    @Test
    void partUrlsAreSignedForTheLifetimeTheyReport() {
        when(gateway.effectivePresignMinutes(15)).thenReturn(12);
        when(s3Service.presignUploadParts(gateway, "b", "big.bin", "u", List.of(1, 2), 12))
                .thenReturn(List.of(new PresignedPartDto(1, "https://p/1"), new PresignedPartDto(2, "https://p/2")));

        var parts = tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(1, 2), null);

        assertThat(parts.parts()).hasSize(2);
        assertThat(parts.expiresInMinutes()).isEqualTo(12);
        assertThat(parts.note()).contains("valid for 12 minutes");
    }

    /** Enforced only by the service before this, where a 400 reaches the model as "the request
     *  could not be completed" - a blank wall in front of a mistake an agent actually makes. */
    @Test
    void aDuplicatePartNumberIsRefusedWithAReasonTheModelCanActOn() {
        assertThatThrownBy(() -> tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(1, 2, 1), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Duplicate part numbers");
        assertThatThrownBy(() -> tools.completeMultipartUpload(
                        connectionId,
                        "b",
                        "big.bin",
                        "u",
                        List.of(new McpCompletedPart(1, "e1"), new McpCompletedPart(1, "e2")),
                        null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Duplicate part numbers")
                .hasMessageContaining("once");

        verify(s3Service, never()).presignUploadParts(any(), any(), any(), any(), any(), anyInt());
        verify(s3Service, never()).completeMultipartUpload(any(), any(), any(), any(), any());
    }

    @Test
    void aBlankUploadIdIsRefusedBeforeAnyUrlIsSigned() {
        assertThatThrownBy(() -> tools.presignUploadParts(connectionId, "b", "big.bin", " ", List.of(1), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("uploadId");

        verify(s3Service, never()).presignUploadParts(any(), any(), any(), any(), any(), anyInt());
    }

    @Test
    void aNullEntryInThePartListIsRefusedRatherThanDereferenced() {
        assertThatThrownBy(() -> tools.completeMultipartUpload(
                        connectionId, "b", "big.bin", "u", Arrays.asList(new McpCompletedPart(1, "e1"), null), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("eTag");

        verify(s3Service, never()).completeMultipartUpload(any(), any(), any(), any(), any());
    }

    /**
     * The check at the start bounds nothing over an upload that runs for hours: something else can
     * write the key in the meantime, and completing is the moment it would be replaced.
     */
    @Test
    void completingRefusesToReplaceAnObjectThatAppearedDuringTheUpload() {
        authenticate(McpScope.FULL);
        when(s3Service.doesObjectExist(gateway, "b", "big.bin")).thenReturn(true);
        when(gateway.isResultOf(eq("b"), eq("big.bin"), eq("u"), any())).thenReturn(false);

        assertThatThrownBy(() -> tools.completeMultipartUpload(
                        connectionId, "b", "big.bin", "u", List.of(new McpCompletedPart(1, PART_ONE)), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists")
                .hasMessageContaining("not this upload's own result");

        verify(s3Service, never()).completeMultipartUpload(any(), any(), any(), any(), any());
    }

    /** A token that may not replace is told the name is taken, and not to pass overwrite. */
    @Test
    void aTokenThatMayNotReplaceIsToldTheNameIsTaken() {
        when(s3Service.doesObjectExist(gateway, "b", "big.bin")).thenReturn(true);

        assertThatThrownBy(() -> tools.startMultipartUpload(
                        connectionId, "b", "big.bin", null, null, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already has that name")
                .hasMessageNotContaining("overwrite=true");
        assertThatThrownBy(() -> tools.startMultipartUpload(
                        connectionId, "b", "big.bin", null, null, null, null, null, null, true))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");
        verify(s3Service, never()).createMultipartUpload(any(), any(), any(), any());
    }

    @Test
    void completingAgainOverItsOwnResultIsAllowedWithoutOverwrite() {
        when(s3Service.doesObjectExist(gateway, "b", "big.bin")).thenReturn(true);
        when(gateway.isResultOf(eq("b"), eq("big.bin"), eq("u"), any())).thenReturn(true);
        when(s3Service.completeMultipartUpload(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "big.bin", 10L, new Date()));

        var result = tools.completeMultipartUpload(
                connectionId, "b", "big.bin", "u", List.of(new McpCompletedPart(1, PART_ONE)), null);

        assertThat(result.key()).isEqualTo("big.bin");
    }

    // --- Azure -------------------------------------------------------------------------------

    /** An account key's upload answers no ETag, so the caller has to be handed it. */
    @Test
    void anAzurePartComesWithTheETagItsUploadWillNotAnswer() {
        connection.setConnector(Connector.AZURE);
        when(gateway.effectivePresignMinutes(15)).thenReturn(15);
        when(s3Service.presignUploadParts(gateway, "b", "big.bin", "u", List.of(1), 15))
                .thenReturn(List.of(new PresignedPartDto(1, "https://p/1", "block-1")));

        var parts = tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(1), null);

        assertThat(parts.parts().getFirst().eTag()).isEqualTo("block-1");
        assertThat(parts.note()).contains("eTag given beside it");
    }

    @Test
    void whatAzureCannotDoWithUnfinishedUploadsIsSaidInWords() {
        connection.setConnector(Connector.AZURE);

        assertThatThrownBy(() -> tools.listMultipartUploads(connectionId, "b", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Azure does not list unfinished uploads");
        assertThatThrownBy(() -> tools.abortUnfinishedUploads(
                        connectionId, "b", List.of(new McpUploadRef("big.bin", "u")), true))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Azure does not list unfinished uploads");
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "big.bin", "u"))
                .thenReturn(true);
        assertThat(tools.abortMultipartUpload(connectionId, "b", "big.bin", "u"))
                .contains("nothing to discard")
                .doesNotContain("Upload u discarded");
    }

    // --- list_multipart_uploads --------------------------------------------------------------

    @Test
    void theListingReportsTheProvidersTruncationRatherThanCountingRows() {
        when(gateway.listMultipartUploads(eq("b"), eq(""), anyInt()))
                .thenReturn(
                        new MultipartUploadPage(List.of(new MultipartUploadSummary("a.bin", "u1", new Date())), true));

        var listed = tools.listMultipartUploads(connectionId, "b", null, null);

        assertThat(listed.uploads()).hasSize(1);
        assertThat(listed.truncated()).isTrue();
        assertThat(listed.note()).contains("More are open").contains("narrow the prefix");
    }

    /** Trimming after the fact would leave the provider's truncation flag describing a page that
     *  was never asked for. */
    @Test
    void theListingAsksTheProviderForItsOwnCeiling() {
        McpMultipartTools cappedAt3 = toolsWith(McpTestProperties.multipartMaxUploadsListed(3));
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(List.of(), false));

        cappedAt3.listMultipartUploads(connectionId, "b", "logs/", null);

        verify(gateway).listMultipartUploads("b", "logs/", 3);
    }

    /** The note is relayed to the user verbatim. */
    @Test
    void anEmptyListingDoesNotClaimNothingIsBilling() {
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(List.of(), false));

        var listed = tools.listMultipartUploads(connectionId, "b", "logs/", null);

        assertThat(listed.note()).contains("can discard").contains("only read").doesNotContain("Nothing is holding");
        assertThat(listed.note()).contains("'logs/'");
    }

    /** A provider that omits the start time would otherwise NPE on the way to the answer. */
    @Test
    void anUploadWithNoStartTimeIsListedWithoutOne() {
        Date started = new Date();
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(
                        List.of(
                                new MultipartUploadSummary("dated.bin", "u1", started),
                                new MultipartUploadSummary("undated.bin", "u2", null)),
                        false));

        var listed = tools.listMultipartUploads(connectionId, "b", null, null);

        assertThat(listed.uploads())
                .extracting(McpUnfinishedUpload::startedAt)
                .containsExactly(started.toInstant(), null);
    }

    /** Unfinished uploads are writes in progress: a token that may not write is not shown them. */
    @Test
    void aTokenThatMayNotWriteIsNotShownUnfinishedUploads() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.listMultipartUploads(connectionId, "b", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");
        verifyNoInteractions(gateway);
    }

    /** A write-only token does see them: it may finish or discard each one. */
    @Test
    void aWriteOnlyTokenSeesUnfinishedUploads() {
        McpTestSecurityContext.authenticate(1L, FilePermissions.of(FilePermission.WRITE));
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(List.of(new MultipartUploadSummary("a.bin", "u1", null)), false));

        assertThat(tools.listMultipartUploads(connectionId, "b", null, null).uploads())
                .hasSize(1);
    }

    private static Date daysAgo(int days) {
        return Date.from(CLOCK.instant().minus(Duration.ofDays(days)));
    }

    @Test
    void theListingReportsEachUploadsAgeInWholeDays() {
        Duration twelveDaysAndThreeHours = Duration.ofDays(12).plusHours(3);
        Date twelveDaysAndThreeHoursAgo = Date.from(CLOCK.instant().minus(twelveDaysAndThreeHours));
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(
                        List.of(
                                new MultipartUploadSummary("old.bin", "u1", twelveDaysAndThreeHoursAgo),
                                new MultipartUploadSummary("undated.bin", "u2", null)),
                        false));

        var listed = tools.listMultipartUploads(connectionId, "b", null, null);

        assertThat(listed.uploads()).extracting(McpUnfinishedUpload::ageDays).containsExactly(12L, null);
    }

    /** The provider lists by key, so a truncated page can hide every old upload past its boundary:
     *  the note has to say so, and an empty filtered answer must not read as "nothing old". */
    @Test
    void olderThanDaysKeepsOnlyOldEnoughUploadsAndSaysWhatItLeftOut() {
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(
                        List.of(
                                new MultipartUploadSummary("old.bin", "u1", daysAgo(12)),
                                new MultipartUploadSummary("new.bin", "u2", daysAgo(1)),
                                new MultipartUploadSummary("undated.bin", "u3", null)),
                        true));

        var listed = tools.listMultipartUploads(connectionId, "b", null, 7);

        assertThat(listed.uploads()).extracting(McpUnfinishedUpload::key).containsExactly("old.bin");
        assertThat(listed.truncated()).isTrue();
        assertThat(listed.note())
                .contains("olderThanDays=7")
                .contains("left out 2")
                .contains("past this page's boundary");
    }

    @Test
    void anEmptyFilteredAnswerDoesNotClaimNothingOldIsOpen() {
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(
                        List.of(new MultipartUploadSummary("new.bin", "u2", daysAgo(1))), false));

        var listed = tools.listMultipartUploads(connectionId, "b", null, 7);

        assertThat(listed.uploads()).isEmpty();
        assertThat(listed.note()).contains("does not mean nothing old is open");
    }

    @Test
    void aFilterOfZeroKeepsEveryDatedUpload() {
        when(gateway.listMultipartUploads(any(), any(), anyInt()))
                .thenReturn(new MultipartUploadPage(
                        List.of(
                                new MultipartUploadSummary("today.bin", "u1", Date.from(CLOCK.instant())),
                                new MultipartUploadSummary("undated.bin", "u2", null)),
                        false));

        var listed = tools.listMultipartUploads(connectionId, "b", null, 0);

        assertThat(listed.uploads()).extracting(McpUnfinishedUpload::key).containsExactly("today.bin");
    }

    @Test
    void aNegativeOlderThanDaysIsRefusedBeforeTheProviderIsAsked() {
        assertThatThrownBy(() -> tools.listMultipartUploads(connectionId, "b", null, -1))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("olderThanDays");
        verify(gateway, never()).listMultipartUploads(any(), any(), anyInt());
    }

    /** Told "discarded" for an upload it never found, a caller stops looking - and the real one
     *  keeps billing where nothing in this product can list or reach it. */
    @Test
    void abortingSaysSoWhenItFoundNoSuchUpload() {
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "big.bin", "upload-1"))
                .thenReturn(false);

        assertThatThrownBy(() -> tools.abortMultipartUpload(connectionId, "b", "big.bin", "upload-1"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("nothing was discarded")
                .hasMessageContaining("still billing");
    }

    /**
     * At the start, not at completion: an upload opened against a key it may not replace bills for
     * its parts until someone notices.
     */
    @Test
    void startingRefusesAnExistingKeyUntilOverwriteIsPassed() {
        authenticate(McpScope.FULL);
        when(s3Service.doesObjectExist(gateway, "b", "big.bin")).thenReturn(true);

        assertThatThrownBy(() -> tools.startMultipartUpload(
                        connectionId, "b", "big.bin", null, null, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists");
        verify(s3Service, never()).createMultipartUpload(any(), any(), any(), any());

        when(s3Service.createMultipartUpload(any(), any(), any(), any())).thenReturn("upload-1");
        assertThat(tools.startMultipartUpload(connectionId, "b", "big.bin", null, null, null, null, null, null, true)
                        .uploadId())
                .isEqualTo("upload-1");
    }

    /** A new object, so the rules that make a value storable at all apply — unlike an edit of one
     *  that already carries it. */
    @Test
    void startingRefusesMetadataThatCannotBeStored() {
        assertThatThrownBy(() -> tools.startMultipartUpload(
                        connectionId, "b", "big.bin", null, null, null, null, null, Map.of("not a token", "x"), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("cannot be stored");

        verify(s3Service, never()).createMultipartUpload(any(), any(), any(), any());
    }

    @Test
    void startingAcceptsMetadataOnlyTheSignedFormWouldPushOverTheCeiling() {
        when(s3Service.createMultipartUpload(any(), any(), any(), any())).thenReturn("upload-1");

        tools.startMultipartUpload(
                connectionId, "b", "a.txt", null, null, null, null, null, Map.of("note", "é".repeat(900)), null);

        verify(s3Service).createMultipartUpload(eq(gateway), eq("b"), eq("a.txt"), any());
    }

    @Test
    void startingCarriesTheContentHeadersAndMetadataToTheUpload() {
        when(s3Service.createMultipartUpload(any(), any(), any(), any())).thenReturn("upload-1");

        tools.startMultipartUpload(
                connectionId,
                "b",
                "big.bin",
                "video/mp4",
                null,
                "en",
                "max-age=60",
                "attachment; filename=\"big.bin\"",
                Map.of("origin", "camera"),
                null);

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(s3Service).createMultipartUpload(eq(gateway), eq("b"), eq("big.bin"), attributes.capture());
        assertThat(attributes.getValue().contentType()).isEqualTo("video/mp4");
        assertThat(attributes.getValue().userMetadata()).containsEntry("origin", "camera");
        assertThat(attributes.getValue().contentLanguage()).isEqualTo("en");
        assertThat(attributes.getValue().cacheControl()).isEqualTo("max-age=60");
        assertThat(attributes.getValue().contentDisposition()).isEqualTo("attachment; filename=\"big.bin\"");
    }

    /**
     * The MCP ceiling, not the REST path's twelve hours: a part URL is an unauthenticated write to
     * the user's bucket that lands in a model's context.
     */
    @Test
    void partUrlsTakeTheMcpPresignCeilingRatherThanTheBrowsersUploadWindow() {
        when(s3Service.presignUploadParts(any(), any(), any(), any(), any(), anyInt()))
                .thenReturn(List.of(new PresignedPartDto(1, "https://signed/1")));
        when(gateway.effectivePresignMinutes(anyInt())).thenAnswer(i -> i.getArgument(0));

        var asked = tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(1), 1440);

        verify(s3Service).presignUploadParts(gateway, "b", "big.bin", "u", List.of(1), 60);
        assertThat(asked.expiresInMinutes()).isEqualTo(60);
    }

    /** Handing back URLs for a different set of parts than was asked for would have the caller
     *  upload against numbers it never planned, and find out at completion. */
    @Test
    void morePartsThanOneAnswerCarriesIsRefusedRatherThanTrimmed() {
        McpMultipartTools cappedAt2 = toolsWith(McpTestProperties.multipartMaxPartsPerCall(2));

        assertThatThrownBy(
                        () -> cappedAt2.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(1, 2, 3), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("at most 2 per call");

        verify(s3Service, never()).presignUploadParts(any(), any(), any(), any(), any(), anyInt());
    }

    @Test
    void aPartNumberOutsideWhatS3AcceptsIsRefused() {
        assertThatThrownBy(() -> tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(0), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("between 1 and 10000");
        assertThatThrownBy(() -> tools.presignUploadParts(connectionId, "b", "big.bin", "u", List.of(10_001), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("between 1 and 10000");

        verify(s3Service, never()).presignUploadParts(any(), any(), any(), any(), any(), anyInt());
    }

    /** The server never sees a part's bytes, so the ETag is the only proof one landed. */
    @Test
    void completingRefusesAPartWithNoETag() {
        assertThatThrownBy(() -> tools.completeMultipartUpload(
                        connectionId,
                        "b",
                        "big.bin",
                        "u",
                        List.of(new McpCompletedPart(1, "etag-1"), new McpCompletedPart(2, " ")),
                        null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Every part needs an eTag");

        verify(s3Service, never()).completeMultipartUpload(any(), any(), any(), any(), any());
    }

    @Test
    void completingPassesEveryPartToTheAssembly() {
        when(s3Service.completeMultipartUpload(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "big.bin", 42L, new Date()));

        var result = tools.completeMultipartUpload(
                connectionId,
                "b",
                "big.bin",
                "u",
                List.of(new McpCompletedPart(1, "etag-1"), new McpCompletedPart(2, "etag-2")),
                null);

        assertThat(result.key()).isEqualTo("big.bin");
        verify(s3Service)
                .completeMultipartUpload(
                        gateway,
                        "b",
                        "big.bin",
                        "u",
                        List.of(new MultipartPart(1, "etag-1"), new MultipartPart(2, "etag-2")));
    }

    /** Nothing was written, and saying so is what stops a model reporting a failed upload as a
     *  deletion. */
    @Test
    void abortingSaysNothingWasWritten() {
        when(s3Service.abortMultipartUploadIfPresent(any(), any(), any(), any()))
                .thenReturn(true);
        String answer = tools.abortMultipartUpload(connectionId, "b", "big.bin", "upload-1");

        assertThat(answer).contains("upload-1").contains("Nothing was written");
        verify(s3Service).abortMultipartUploadIfPresent(gateway, "b", "big.bin", "upload-1");
    }

    // --- abort_unfinished_uploads ---------------------------------------------------------------

    /** What the tool's lookup under the exact key finds. */
    private void openUpload(String key, String uploadId, Date started) {
        when(gateway.listMultipartUploads(eq("b"), eq(key), anyInt()))
                .thenReturn(
                        new MultipartUploadPage(List.of(new MultipartUploadSummary(key, uploadId, started)), false));
    }

    private static List<McpUploadRef> one(String key, String uploadId) {
        return List.of(new McpUploadRef(key, uploadId));
    }

    @Test
    void aReadTokenCannotDiscardAnything() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.abortUnfinishedUploads(connectionId, "b", List.of(), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files")
                .hasMessageNotContaining("at least one");
    }

    @Test
    void anEmptyBatchIsRefusedBeforeAnythingIsLookedUp() {
        assertThatThrownBy(() -> tools.abortUnfinishedUploads(connectionId, "b", List.of(), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("at least one");
        verify(gateway, never()).listMultipartUploads(any(), any(), anyInt());
    }

    @Test
    void moreEntriesThanOneCallTakesIsRefusedRatherThanTrimmed() {
        McpMultipartTools cappedAt2 = toolsWith(McpTestProperties.multipartMaxAbortsPerCall(2));
        List<McpUploadRef> three =
                List.of(new McpUploadRef("a", "1"), new McpUploadRef("b", "2"), new McpUploadRef("c", "3"));

        assertThatThrownBy(() -> cappedAt2.abortUnfinishedUploads(connectionId, "b", three, true))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("at most 2");
        verify(s3Service, never()).abortMultipartUploadIfPresent(any(), any(), any(), any());
    }

    /** A model resending the same entry twice - from a listing walked across two pages, say - must
     *  not see it double-counted or aborted twice. */
    @Test
    void aDuplicateEntryYieldsExactlyOneOutcome() {
        openUpload("old.bin", "u1", daysAgo(12));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "old.bin", "u1"))
                .thenReturn(true);
        List<McpUploadRef> duplicated = List.of(new McpUploadRef("old.bin", "u1"), new McpUploadRef("old.bin", "u1"));

        var result = tools.abortUnfinishedUploads(connectionId, "b", duplicated, null);

        assertThat(result.outcomes()).hasSize(1);
        assertThat(result.outcomes().get(0).status()).isEqualTo("aborted");
        verify(s3Service, times(1)).abortMultipartUploadIfPresent(gateway, "b", "old.bin", "u1");
    }

    @Test
    void aBlankEntryRefusesTheWholeBatchBeforeItsNeighboursAreDiscarded() {
        List<McpUploadRef> batch = List.of(new McpUploadRef("old.bin", "u1"), new McpUploadRef("x.bin", " "));

        assertThatThrownBy(() -> tools.abortUnfinishedUploads(connectionId, "b", batch, true))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Nothing was discarded");
        verify(gateway, never()).listMultipartUploads(any(), any(), anyInt());
        verify(s3Service, never()).abortMultipartUploadIfPresent(any(), any(), any(), any());
    }

    @Test
    void aRecentUploadIsRefusedAndNeverAborted() {
        openUpload("new.bin", "u2", Date.from(CLOCK.instant().minus(Duration.ofHours(23))));

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("new.bin", "u2"), null);

        assertThat(result.refused()).isEqualTo(1);
        assertThat(result.outcomes().get(0).status()).isEqualTo("refused");
        assertThat(result.outcomes().get(0).reason()).isEqualTo("recent");
        assertThat(result.note()).contains("includeRecent");
        verify(s3Service, never()).abortMultipartUploadIfPresent(any(), any(), any(), any());
    }

    @Test
    void includeRecentDiscardsTheSameUpload() {
        openUpload("new.bin", "u2", Date.from(CLOCK.instant().minus(Duration.ofHours(23))));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "new.bin", "u2"))
                .thenReturn(true);

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("new.bin", "u2"), true);

        assertThat(result.aborted()).isEqualTo(1);
        assertThat(result.outcomes().get(0).status()).isEqualTo("aborted");
        assertThat(result.outcomes().get(0).reason()).isNull();
        verify(s3Service).abortMultipartUploadIfPresent(gateway, "b", "new.bin", "u2");
    }

    /** An age that cannot be claimed is treated as recent: the safe side for something that
     *  might still be a running transfer. */
    @Test
    void anUndatedUploadCountsAsRecent() {
        openUpload("undated.bin", "u3", null);

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("undated.bin", "u3"), null);

        assertThat(result.outcomes().get(0).status()).isEqualTo("refused");
        verify(s3Service, never()).abortMultipartUploadIfPresent(any(), any(), any(), any());
    }

    @Test
    void anOldUploadIsDiscardedWithoutIncludeRecent() {
        openUpload("old.bin", "u1", daysAgo(12));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "old.bin", "u1"))
                .thenReturn(true);

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("old.bin", "u1"), null);

        assertThat(result.aborted()).isEqualTo(1);
        assertThat(result.note()).contains("1 upload(s) discarded");
    }

    /** Told "discarded" for an id it never found, a caller stops looking, and the real upload keeps
     *  billing where nothing can reach it. */
    @Test
    void anIdThatIsNotOpenAtItsKeyIsFailedNotAborted() {
        openUpload("old.bin", "other", daysAgo(12));

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("old.bin", "u1"), true);

        assertThat(result.failed()).isEqualTo(1);
        assertThat(result.outcomes().get(0).status()).isEqualTo("failed");
        assertThat(result.outcomes().get(0).reason()).contains("still billing");
        verify(s3Service, never()).abortMultipartUploadIfPresent(any(), any(), any(), any());
    }

    @Test
    void anUploadGoneBetweenTheLookupAndTheAbortIsFailedWithItsOwnReason() {
        openUpload("old.bin", "u1", daysAgo(12));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "old.bin", "u1"))
                .thenReturn(false);

        var result = tools.abortUnfinishedUploads(connectionId, "b", one("old.bin", "u1"), null);

        assertThat(result.outcomes().get(0).status()).isEqualTo("failed");
        assertThat(result.outcomes().get(0).reason()).contains("no longer open");
    }

    @Test
    void oneEntrysProviderFailureLeavesTheOthersProcessed() {
        openUpload("old.bin", "u1", daysAgo(12));
        openUpload("older.bin", "u2", daysAgo(30));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "old.bin", "u1"))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "older.bin", "u2"))
                .thenReturn(true);

        var result = tools.abortUnfinishedUploads(
                connectionId,
                "b",
                List.of(new McpUploadRef("old.bin", "u1"), new McpUploadRef("older.bin", "u2")),
                null);

        assertThat(result.outcomes()).extracting(McpAbortOutcome::status).containsExactly("failed", "aborted");
        assertThat(result.outcomes().get(0).reason()).contains("AccessDenied");
        assertThat(result.note()).contains("1 upload(s) discarded").contains("1 could not be discarded");
        verify(s3ClientProvider, times(1))
                .getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any());
    }

    /** A key the grant refuses stays on its own entry: the rest of the batch still runs, and the
     *  model gets the boundary wording rather than a whole-call refusal. */
    @Test
    void aScopeRefusalOnOneEntryLeavesTheOthersProcessed() {
        when(gateway.listMultipartUploads(eq("b"), eq("outside.bin"), anyInt()))
                .thenThrow(ScopeDeniedException.outOfScope());
        openUpload("older.bin", "u2", daysAgo(30));
        when(s3Service.abortMultipartUploadIfPresent(gateway, "b", "older.bin", "u2"))
                .thenReturn(true);

        var result = tools.abortUnfinishedUploads(
                connectionId,
                "b",
                List.of(new McpUploadRef("outside.bin", "u1"), new McpUploadRef("older.bin", "u2")),
                null);

        assertThat(result.outcomes()).extracting(McpAbortOutcome::status).containsExactly("failed", "aborted");
        assertThat(result.outcomes().get(0).reason()).contains("list_connections");
    }

    /** Through the gateway, as the listing tool does: the service's mapping is shaped for HTTP and
     *  would reach the model as "the provider rejected the parts". */
    @Test
    void theLookupAsksTheGatewayUnderTheExactKeyNotTheService() {
        openUpload("old.bin", "u1", daysAgo(12));
        when(s3Service.abortMultipartUploadIfPresent(any(), any(), any(), any()))
                .thenReturn(true);

        tools.abortUnfinishedUploads(connectionId, "b", one("old.bin", "u1"), null);

        verify(gateway).listMultipartUploads("b", "old.bin", 1000);
        verify(s3Service, never()).listUnfinishedUploads(any(), any(), any());
    }

    private void authenticate(McpScope scope) {
        McpTestSecurityContext.authenticate(1L, scope);
    }
}
