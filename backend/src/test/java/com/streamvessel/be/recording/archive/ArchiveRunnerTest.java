package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.MissingSourceUsersException;
import com.streamvessel.be.recording.RecordingSources;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.UploadedPart;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.util.Sha256;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomArchiveUser;
import com.streamvessel.be.zoom.ZoomClient;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomReauthorizeException;
import com.streamvessel.be.zoom.ZoomRecordingSource;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.api.ZoomDownload;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomRecordingPage;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** One archive run: what it copies, what it refuses, and when it trashes. */
class ArchiveRunnerTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID DESTINATION = UUID.fromString("22222222-2222-3333-4444-555555555555");
    private static final UUID RULE = UUID.fromString("99999999-2222-3333-4444-555555555555");
    private static final Instant MEETING_START = Instant.parse("2026-10-20T12:00:00Z");
    private static final String DOWNLOAD = "https://us06web.zoom.us/rec/download/abc";

    private final ZoomApi api = mock(ZoomApi.class);
    private final ZoomTokenService tokens = mock(ZoomTokenService.class);
    private final ArchiveDestinations destinations = mock(ArchiveDestinations.class);
    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final FakeDestination destination = new FakeDestination();
    private final Map<String, ArchiveItem> stored = new HashMap<>();
    private final List<LocalDate> windowStarts = new ArrayList<>();
    private final List<Duration> pauses = new ArrayList<>();
    private final OAuthConnectionTokenRepository grants = mock(OAuthConnectionTokenRepository.class);
    private final CompanyZoom company = mock(CompanyZoom.class);
    private ZoomRecordingSource zoomSource;
    private ArchiveRunner runner;

    private List<ZoomMeeting> meetings = List.of();

    @BeforeEach
    void setUp() {
        ZoomClient client = new ZoomClient(tokens, api);
        zoomSource = new ZoomRecordingSource(client, tokens, OptionalBean.of(CompanyZoom.class, company));
        OAuthConnectionToken zoomGrant = new OAuthConnectionToken();
        zoomGrant.setProvider("zoom");
        when(grants.findById(SOURCE)).thenReturn(Optional.of(zoomGrant));
        runner = new ArchiveRunner(
                new RecordingSources(List.of(zoomSource)),
                grants,
                destinations,
                items,
                rules,
                Clock.fixed(NOW, ZoneOffset.UTC));
        runner.pause = duration -> pauses.add(duration);
        when(tokens.accessToken(SOURCE)).thenReturn("token");
        when(tokens.kindOf(SOURCE)).thenReturn(ZoomKind.PERSONAL);
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setTimeZone("Europe/Berlin");
        when(tokens.grant(SOURCE)).thenReturn(grant);
        when(destinations.open(any(), any(), any())).thenReturn(destination);
        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        when(items.findByRuleIdAndFileIdIn(eq(RULE), any()))
                .thenAnswer(call -> call.<Collection<String>>getArgument(1).stream()
                        .map(stored::get)
                        .filter(Objects::nonNull)
                        .toList());
        when(items.existsByRuleIdAndDestinationKeyInAndRecordingIdNot(eq(RULE), any(), any()))
                .thenAnswer(call -> stored.values().stream()
                        .anyMatch(i -> call.<Collection<String>>getArgument(1).contains(i.getDestinationKey())
                                && !call.<String>getArgument(2).equals(i.getRecordingId())));
        when(items.save(any())).thenAnswer(call -> {
            ArchiveItem item = call.getArgument(0);
            stored.put(item.getFileId(), item);
            return item;
        });
        when(items.findTrashable(eq(RULE), any()))
                .thenAnswer(call -> stored.values().stream()
                        .filter(i -> ArchiveItem.COPIED.equals(i.getStatus()))
                        .filter(i -> !i.getCopiedAt().isAfter(call.<Instant>getArgument(1)))
                        .toList());
        when(api.listRecordings(eq("token"), any(), any(), any(), anyInt(), any()))
                .thenAnswer(call -> {
                    LocalDate from = call.getArgument(2);
                    LocalDate to = call.getArgument(3);
                    windowStarts.add(from);
                    boolean covers =
                            !MEETING_START.atZone(ZoneOffset.UTC).toLocalDate().isBefore(from)
                                    && !MEETING_START
                                            .atZone(ZoneOffset.UTC)
                                            .toLocalDate()
                                            .isAfter(to);
                    return new ZoomRecordingPage(covers ? meetings : List.of(), null, covers ? meetings.size() : 0);
                });
    }

    private static ArchiveRule rule() {
        ArchiveRule rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setUserId(1L);
        rule.setSourceConnectionId(SOURCE);
        rule.setDestinationConnectionId(DESTINATION);
        rule.setDestinationBucket("bucket");
        rule.setDestinationPrefix("archive/");
        rule.setKinds("VIDEO,TRANSCRIPT");
        rule.setAfterCopy(ArchiveService.KEEP);
        rule.setTrashAfterDays(0);
        rule.setIntervalHours(24);
        rule.setArchiveFrom(LocalDate.parse("2026-10-01"));
        rule.setEnabled(true);
        return rule;
    }

    private static ZoomFile file(String id, String fileType, String recordingType, long size, String status) {
        return new ZoomFile(id, fileType, fileType, recordingType, size, MEETING_START, null, status, DOWNLOAD + id);
    }

    private static ZoomMeeting meeting(String hostEmail, ZoomFile... files) {
        return meetingWithUuid("uu/id==", hostEmail, files);
    }

    private static ZoomMeeting meetingWithUuid(String uuid, String hostEmail, ZoomFile... files) {
        return new ZoomMeeting(uuid, 42, "Weekly sync", MEETING_START, 30, "host", hostEmail, 100, List.of(files));
    }

    private void zoomSends(String fileId, byte[] bytes, long contentLength) {
        when(api.openDownload("token", DOWNLOAD + fileId, null))
                .thenAnswer(call -> new ZoomDownload(
                        200, new ByteArrayInputStream(bytes), "video/mp4", contentLength, null, () -> {}));
    }

    private static byte[] bytes(int n) {
        return new byte[n];
    }

    @Test
    void aCompletedFileOfAChosenKindIsCopiedUnderTheNamedKey() {
        meetings = List.of(meeting(
                null,
                file("v", "MP4", "speaker_view", 10, "completed"),
                file("c", "CHAT", "chat_file", 5, "completed"),
                file("p", "MP4", "gallery_view", 10, "processing")));
        zoomSends("v", bytes(10), 10);

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(destination.objects)
                .containsOnlyKeys("archive/2026/10/2026-10-20 14.00 Weekly sync/Speaker view.mp4");
        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(item.getCopiedAt()).isEqualTo(NOW);
        assertThat(item.getSize()).isEqualTo(10);
        assertThat(item.getRecordingId()).isEqualTo("uu/id==");
        assertThat(stored).doesNotContainKeys("c", "p");
        assertThat(result.copied()).isEqualTo(1);
        assertThat(result.clean()).isTrue();
        assertThat(result.status()).isEqualTo("OK");
    }

    // Same topic, same minute: the folder names agree, so the second meeting must not overwrite the first.
    @Test
    void aSecondMeetingWithTheSameFolderNameGetsAFolderOfItsOwn() {
        meetings = List.of(
                meetingWithUuid("first==", null, file("v1", "MP4", "speaker_view", 10, "completed")),
                meetingWithUuid("second==", null, file("v2", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v1", bytes(10), 10);
        zoomSends("v2", bytes(10), 10);

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        String folder = "archive/2026/10/2026-10-20 14.00 Weekly sync";
        String second = folder + " [" + Sha256.hex("second==").substring(0, 8) + "]/Speaker view.mp4";
        assertThat(destination.objects).containsOnlyKeys(folder + "/Speaker view.mp4", second);
        assertThat(stored.get("v1").getDestinationKey()).isEqualTo(folder + "/Speaker view.mp4");
        assertThat(stored.get("v2").getDestinationKey()).isEqualTo(second);
        assertThat(result.copied()).isEqualTo(2);
    }

    @Test
    void aMeetingWhoseKeysAreItsOwnKeepsThePlainFolder() {
        meetings = List.of(meeting(
                null,
                file("v", "MP4", "speaker_view", 10, "completed"),
                file("t", "TRANSCRIPT", "audio_transcript", 4, "completed")));
        // A retry of this meeting's own earlier attempt is no collision.
        stored.put("v", failed("v", 1));
        stored.get("v").setRecordingId("uu/id==");
        stored.get("v").setDestinationKey("archive/2026/10/2026-10-20 14.00 Weekly sync/Speaker view.mp4");
        zoomSends("v", bytes(10), 10);
        zoomSends("t", bytes(4), 4);

        runner.run(rule(), "worker");

        assertThat(destination.objects).hasSize(2);
        assertThat(destination.objects.keySet())
                .allMatch(key -> key.startsWith("archive/2026/10/2026-10-20 14.00 Weekly sync/"));
    }

    @Test
    void aPersonalItemRecordsTheZoomUserIdNotMe() {
        tokens.grant(SOURCE).setExternalUserId("zoom-user-7");
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(10), 10);

        runner.run(rule(), "worker");

        assertThat(stored.get("v").getSourceUserId()).isEqualTo("zoom-user-7");
        verify(api, atLeastOnce()).listRecordings(eq("token"), eq("me"), any(), any(), anyInt(), any());
    }

    private void companyWalks(ZoomArchiveUser user, List<String> missing) {
        when(tokens.kindOf(SOURCE)).thenReturn(ZoomKind.COMPANY);
        when(company.hostFolder(eq(user), any())).thenReturn("ann@corp.test/");
        doAnswer(call -> {
                    call.<Consumer<ZoomArchiveUser>>getArgument(1).accept(user);
                    if (!missing.isEmpty()) {
                        throw new MissingSourceUsersException("Zoom", missing);
                    }
                    return null;
                })
                .when(company)
                .walkUsers(any(), any());
        meetings = List.of(meeting("ann@corp.test", file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(10), 10);
    }

    @Test
    void aCompanyRunListsTheUserByIdAndKeepsTheHostsFolder() {
        companyWalks(new ZoomArchiveUser("u1", "ann@corp.test", ZoneOffset.UTC), List.of());

        assertThat(runner.run(rule(), "worker").status()).isEqualTo("OK");

        assertThat(destination.objects)
                .containsOnlyKeys("archive/ann@corp.test/2026/10/2026-10-20 12.00 Weekly sync/Speaker view.mp4");
        assertThat(stored.get("v").getSourceUserId()).isEqualTo("u1");
        verify(api, atLeastOnce()).listRecordings(eq("token"), eq("u1"), any(), any(), anyInt(), any());
    }

    @Test
    void aMissingUserMakesTheRunPartialAndTheTrashStepStillRuns() {
        companyWalks(new ZoomArchiveUser("u1", "ann@corp.test", ZoneOffset.UTC), List.of("gone@corp.test"));
        ArchiveRule rule = rule();
        rule.setAfterCopy(ArchiveService.TRASH);

        ArchiveRunner.Result result = runner.run(rule, "worker");

        assertThat(result.copied()).isEqualTo(1);
        assertThat(result.status()).isEqualTo("PARTIAL");
        assertThat(result.error()).contains("gone@corp.test");
        assertThat(result.clean()).isTrue();
        verify(api).trashFile(eq("token"), any(), eq("v"));
    }

    @Test
    void aCompanyRuleSaysTheFeatureIsOffWhenItMayNotRun() {
        when(tokens.kindOf(SOURCE)).thenThrow(new CompanyConnectionsOffException("Zoom"));

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(result.error()).isEqualTo(CompanyConnectionsOffException.message("Zoom"));
        assertThat(result.clean()).isFalse();
    }

    @Test
    void aPersonalListingThatIsNotFoundStillFailsTheRun() {
        when(api.listRecordings(eq("token"), eq("me"), any(), any(), anyInt(), any()))
                .thenThrow(new ZoomApiException(404, "1001", "User does not exist"));

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(result.status()).isEqualTo("FAILED");
        assertThat(result.usersMissing()).isFalse();
        assertThat(result.clean()).isFalse();
    }

    @Test
    void aRunWhoseOnlyProblemIsAMissingUserIsPartialNotFailed() {
        assertThat(new ArchiveRunner.Result(0, 0, 0, false, "Zoom no longer has x", true).status())
                .isEqualTo("PARTIAL");
        assertThat(new ArchiveRunner.Result(0, 0, 1, false, "Zoom no longer has x", true).status())
                .isEqualTo("PARTIAL");
        assertThat(new ArchiveRunner.Result(0, 0, 0, false, "Zoom could not be reached").status())
                .isEqualTo("FAILED");
    }

    @Test
    void aDownloadShorterThanZoomsSizeFailsTheItem() {
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(5), -1);

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(item.getAttempts()).isEqualTo(1);
        // A download cut short is the network, not the file: retried within the run, then left to the next.
        assertThat(item.getError()).contains("ended after 5 of 10 bytes");
        assertThat(pauses).isEqualTo(ArchiveRunner.RETRY_PAUSES);
        assertThat(result.clean()).isFalse();
        assertThat(result.status()).isEqualTo("FAILED");
    }

    @Test
    void aDownloadLongerThanZoomsSizeFailsAndTheWriteIsRemoved() {
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(12), -1);

        runner.run(rule(), "worker");

        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(destination.objects).isEmpty();
    }

    @Test
    void aContentLengthOtherThanZoomsSizeFailsBeforeAnythingIsWritten() {
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(11), 11);

        runner.run(rule(), "worker");

        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(destination.puts).isZero();
    }

    @Test
    void aStoredObjectOfAnotherSizeFailsTheItem() {
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(10), 10);
        destination.reportSize = 9L;

        runner.run(rule(), "worker");

        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(stored.get("v").getError()).contains("9 bytes");
    }

    @Test
    void aFailedItemIsRetriedButNotAfterFiveAttempts() {
        meetings = List.of(meeting(
                null,
                file("v", "MP4", "speaker_view", 10, "completed"),
                file("t", "TRANSCRIPT", "audio_transcript", 4, "completed")));
        stored.put("v", failed("v", ArchiveRunner.MAX_ATTEMPTS));
        stored.put("t", failed("t", 2));
        zoomSends("t", bytes(4), 4);

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        verify(api, never()).openDownload("token", DOWNLOAD + "v", null);
        assertThat(stored.get("t").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.FAILED);
        // A file past its attempts is not a failure of this sweep, so the watermark may move on.
        assertThat(result.clean()).isTrue();
    }

    @Test
    void aCopiedOrTrashedFileIsNeverCopiedAgain() {
        meetings = List.of(meeting(
                null,
                file("v", "MP4", "speaker_view", 10, "completed"),
                file("t", "TRANSCRIPT", "audio_transcript", 4, "completed")));
        stored.put("v", copied("v", NOW.minus(Duration.ofDays(1)), "k1"));
        ArchiveItem trashed = copied("t", NOW.minus(Duration.ofDays(1)), "k2");
        trashed.setStatus(ArchiveItem.TRASHED);
        stored.put("t", trashed);

        runner.run(rule(), "worker");

        verify(api, never()).openDownload(any(), any(), any());
    }

    @Test
    void aFileIsTrashedOnlyOnceItsCopyIsVerifiedAndOldEnough() {
        ArchiveRule rule = rule();
        rule.setAfterCopy(ArchiveService.TRASH);
        rule.setTrashAfterDays(7);
        stored.put("old", copied("old", NOW.minus(Duration.ofDays(8)), "k/old"));
        stored.put("recent", copied("recent", NOW.minus(Duration.ofDays(2)), "k/recent"));
        stored.put("missing", copied("missing", NOW.minus(Duration.ofDays(8)), "k/missing"));
        stored.put("resized", copied("resized", NOW.minus(Duration.ofDays(8)), "k/resized"));
        destination.objects.put("k/old", 10L);
        destination.objects.put("k/recent", 10L);
        destination.objects.put("k/resized", 3L);

        ArchiveRunner.Result result = runner.run(rule, "worker");

        verify(api).trashFile("token", "meeting", "old");
        verify(api, never()).trashFile("token", "meeting", "recent");
        verify(api, never()).trashFile("token", "meeting", "missing");
        verify(api, never()).trashFile("token", "meeting", "resized");
        assertThat(stored.get("old").getStatus()).isEqualTo(ArchiveItem.TRASHED);
        assertThat(stored.get("old").getTrashedAt()).isEqualTo(NOW);
        assertThat(stored.get("recent").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("missing").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("missing").getError()).contains("Not moved to Zoom trash");
        assertThat(result.trashed()).isEqualTo(1);
        assertThat(result.status()).isEqualTo("PARTIAL");
    }

    @Test
    void deleteRemovesAVerifiedCopyPermanentlyAtOnceAndNeverTrashes() {
        ArchiveRule rule = rule();
        rule.setAfterCopy(ArchiveService.DELETE);
        rule.setTrashAfterDays(7);
        stored.put("fresh", copied("fresh", NOW.minus(Duration.ofMinutes(1)), "k/fresh"));
        stored.put("missing", copied("missing", NOW.minus(Duration.ofMinutes(1)), "k/missing"));
        destination.objects.put("k/fresh", 10L);

        runner.run(rule, "worker");

        verify(api).deleteFile("token", "meeting", "fresh");
        verify(api, never()).deleteFile("token", "meeting", "missing");
        verify(api, never()).trashFile(any(), any(), any());
        assertThat(stored.get("fresh").getStatus()).isEqualTo(ArchiveItem.DELETED);
        assertThat(stored.get("missing").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("missing").getError()).contains("Not deleted from Zoom");
    }

    @Test
    void aRefusedDeleteKeepsTheItemCopiedAndSaysWhy() {
        ArchiveRule rule = rule();
        rule.setAfterCopy(ArchiveService.DELETE);
        stored.put("f", copied("f", NOW.minus(Duration.ofMinutes(1)), "k/f"));
        destination.objects.put("k/f", 10L);
        doThrow(new ZoomApiException(500, null, "down")).when(api).deleteFile("token", "meeting", "f");

        ArchiveRunner.Result result = runner.run(rule, "worker");

        assertThat(stored.get("f").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("f").getError()).startsWith("Not deleted from Zoom");
        assertThat(result.failed()).isEqualTo(1);
    }

    @Test
    void keepNeverTrashes() {
        stored.put("old", copied("old", NOW.minus(Duration.ofDays(30)), "k/old"));
        destination.objects.put("k/old", 10L);

        runner.run(rule(), "worker");

        verify(api, never()).trashFile(any(), any(), any());
    }

    @Test
    void aFileZoomNoLongerHasCountsAsTrashed() {
        ArchiveRule rule = rule();
        rule.setAfterCopy(ArchiveService.TRASH);
        stored.put("gone", copied("gone", NOW.minus(Duration.ofDays(1)), "k/gone"));
        destination.objects.put("k/gone", 10L);
        doThrow(new ZoomApiException(404, "3301", "gone")).when(api).trashFile("token", "meeting", "gone");

        runner.run(rule, "worker");

        assertThat(stored.get("gone").getStatus()).isEqualTo(ArchiveItem.TRASHED);
    }

    @Test
    void theWalkStartsThreeDaysBeforeTheWatermarkInThirtyDayWindows() {
        ArchiveRule rule = rule();
        rule.setArchiveFrom(LocalDate.parse("2026-08-01"));

        runner.run(rule, "worker");
        assertThat(windowStarts)
                .containsExactly(
                        LocalDate.parse("2026-08-01"),
                        LocalDate.parse("2026-08-31"),
                        LocalDate.parse("2026-09-30"),
                        LocalDate.parse("2026-10-30"));

        windowStarts.clear();
        rule.setWatermark(LocalDate.parse("2026-10-25"));
        runner.run(rule, "worker");
        assertThat(windowStarts).containsExactly(LocalDate.parse("2026-10-22"));
    }

    @Test
    void aRecordingStartedBeforeArchiveFromIsIgnored() {
        ArchiveRule rule = rule();
        rule.setArchiveFrom(LocalDate.parse("2026-10-21"));
        rule.setWatermark(null);
        // Zoom's window is by date and its zone is not ours: a listing may hold an earlier start.
        when(api.listRecordings(eq("token"), any(), any(), any(), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(
                        List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed"))), null, 1));

        runner.run(rule, "worker");

        verify(api, never()).openDownload(any(), any(), any());
    }

    @Test
    void aLostGrantEndsTheRunAsFailedWithoutAnException() {
        when(tokens.kindOf(SOURCE)).thenThrow(new ZoomReauthorizeException(SOURCE));

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(result.error()).contains("sign in again");
        assertThat(result.status()).isEqualTo("FAILED");
        assertThat(result.clean()).isFalse();
    }

    @Test
    void aClaimTakenByAnotherWorkerStopsTheRun() {
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
        zoomSends("v", bytes(10), 10);
        when(rules.renewClaim(any(), any(), any())).thenReturn(0);

        assertThatThrownBy(() -> runner.run(rule(), "worker")).isInstanceOf(ArchiveRunner.LostClaimException.class);
    }

    @Test
    void theExactLengthStreamCountsSkippedBytes() throws IOException {
        var in = new ArchiveRunner.ExactLengthInputStream(new ByteArrayInputStream(bytes(10)), 10, "Zoom");
        assertThat(in.skip(4)).isEqualTo(4);
        assertThat(in.readAllBytes()).hasSize(6);
        assertThat(in.hasMore()).isFalse();
    }

    private static ArchiveItem failed(String fileId, int attempts) {
        ArchiveItem item = new ArchiveItem();
        item.setRuleId(RULE);
        item.setFileId(fileId);
        item.setStatus(ArchiveItem.FAILED);
        item.setAttempts(attempts);
        return item;
    }

    private static ArchiveItem copied(String fileId, Instant copiedAt, String key) {
        ArchiveItem item = new ArchiveItem();
        item.setRuleId(RULE);
        item.setFileId(fileId);
        item.setRecordingId("meeting");
        item.setStatus(ArchiveItem.COPIED);
        item.setCopiedAt(copiedAt);
        item.setSize(10);
        item.setDestinationConnectionId(DESTINATION);
        item.setDestinationBucket("bucket");
        item.setDestinationKey(key);
        return item;
    }

    // ---- Resuming a large file. Parts are 4 bytes here, so a 10-byte recording is 4 + 4 + 2. ----

    private static final String KEY = "archive/2026/10/2026-10-20 14.00 Weekly sync/Speaker view.mp4";

    private static byte[] numbered(int n) {
        byte[] bytes = new byte[n];
        for (int i = 0; i < n; i++) {
            bytes[i] = (byte) i;
        }
        return bytes;
    }

    /** One file as Zoom serves it: honours a Range unless told not to, and cuts opens as planned. */
    private final class ZoomFileServer {
        final byte[] content;
        final List<String> ranges = new ArrayList<>();
        final java.util.ArrayDeque<Integer> cuts = new java.util.ArrayDeque<>();
        boolean ignoreRange;
        String contentRange;

        ZoomFileServer(String fileId, byte[] content) {
            this.content = content;
            when(api.openDownload(eq("token"), eq(DOWNLOAD + fileId), any()))
                    .thenAnswer(call -> open(call.getArgument(2)));
        }

        /** The next opens send this many bytes each, then drop the connection. */
        ZoomFileServer cut(Integer... afterBytes) {
            cuts.addAll(List.of(afterBytes));
            return this;
        }

        private ZoomDownload open(String range) {
            ranges.add(range);
            int from = 0;
            int status = 200;
            String sentRange = null;
            if (range != null && !ignoreRange) {
                from = Integer.parseInt(range.substring("bytes=".length(), range.length() - 1));
                status = 206;
                sentRange = contentRange != null
                        ? contentRange
                        : "bytes " + from + "-" + (content.length - 1) + "/" + content.length;
            }
            InputStream body = new ByteArrayInputStream(content, from, content.length - from);
            Integer cut = cuts.poll();
            if (cut != null) {
                body = cutAfter(body, cut);
            }
            return new ZoomDownload(status, body, "video/mp4", content.length - from, sentRange, () -> {});
        }
    }

    private static InputStream cutAfter(InputStream in, int limit) {
        return new InputStream() {
            private int sent;

            @Override
            public int read() throws IOException {
                if (sent >= limit) {
                    throw new IOException("Connection reset");
                }
                int b = in.read();
                if (b >= 0) {
                    sent++;
                }
                return b;
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                if (sent >= limit) {
                    throw new IOException("Connection reset");
                }
                int n = in.read(buffer, offset, Math.min(length, limit - sent));
                if (n > 0) {
                    sent += n;
                }
                return n;
            }
        };
    }

    private void bigFile() {
        runner.partSize = 4;
        meetings = List.of(meeting(null, file("v", "MP4", "speaker_view", 10, "completed")));
    }

    @Test
    void aFileOverAPartGoesUpInPartsAndArrivesWhole() {
        bigFile();
        ZoomFileServer zoom = new ZoomFileServer("v", numbered(10));

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(destination.completedBytes.get(KEY)).isEqualTo(numbered(10));
        assertThat(destination.puts).isZero();
        assertThat(zoom.ranges).containsExactly((String) null);
        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(item.getUploadId()).isNull();
        assertThat(result.copied()).isEqualTo(1);
        // Renewed after each of the three parts, then after the file: a slow file keeps its claim.
        verify(rules, org.mockito.Mockito.atLeast(4)).renewClaim(any(), any(), any());
    }

    @Test
    void aDownloadCutMidFileResumesWithinTheRunFromTheNextPart() {
        bigFile();
        // Part 1 (bytes 0-3) lands; the connection drops two bytes into part 2.
        ZoomFileServer zoom = new ZoomFileServer("v", numbered(10)).cut(6);

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(zoom.ranges).containsExactly(null, "bytes=4-");
        assertThat(destination.started).hasSize(1);
        assertThat(destination.completedBytes.get(KEY)).isEqualTo(numbered(10));
        assertThat(pauses).containsExactly(ArchiveRunner.RETRY_PAUSES.get(0));
        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(item.getAttempts()).isZero();
        assertThat(result.clean()).isTrue();
    }

    @Test
    void aCopyCutOnEveryRetryKeepsItsUploadAndTheNextRunResumesIt() {
        bigFile();
        // Part 1 lands on the first open; every retry from byte 4 drops after one byte.
        ZoomFileServer zoom = new ZoomFileServer("v", numbered(10)).cut(5, 1, 1, 1);

        ArchiveRunner.Result first = runner.run(rule(), "worker");

        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(item.getAttempts()).isEqualTo(1);
        assertThat(item.getUploadId()).isEqualTo("upload-1");
        assertThat(destination.aborted).isEmpty();
        assertThat(first.clean()).isFalse();

        ArchiveRunner.Result second = runner.run(rule(), "worker");

        assertThat(zoom.ranges.get(zoom.ranges.size() - 1)).isEqualTo("bytes=4-");
        assertThat(destination.started).containsExactly("upload-1");
        assertThat(destination.completedBytes.get(KEY)).isEqualTo(numbered(10));
        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("v").getUploadId()).isNull();
        assertThat(second.copied()).isEqualTo(1);
    }

    @Test
    void aRangeZoomIgnoresIsReadFromTheStartAndPassedOver() {
        bigFile();
        ZoomFileServer zoom = new ZoomFileServer("v", numbered(10)).cut(6);
        zoom.ignoreRange = true;

        runner.run(rule(), "worker");

        assertThat(zoom.ranges).containsExactly(null, "bytes=4-");
        assertThat(destination.completedBytes.get(KEY)).isEqualTo(numbered(10));
    }

    @Test
    void aRangeAnsweredFromTheWrongByteDiscardsTheUploadInsteadOfRetrying() {
        bigFile();
        ZoomFileServer zoom = new ZoomFileServer("v", numbered(10)).cut(6);
        zoom.contentRange = "bytes 0-9/10";

        runner.run(rule(), "worker");

        ArchiveItem item = stored.get("v");
        assertThat(item.getStatus()).isEqualTo(ArchiveItem.FAILED);
        assertThat(item.getError()).contains("asked Zoom for the bytes from 4");
        assertThat(item.getUploadId()).isNull();
        assertThat(destination.aborted).containsExactly("upload-1");
        // Only the dropped connection was waited on; the wrong range is not retried.
        assertThat(pauses).hasSize(1);
        assertThat(destination.objects).doesNotContainKey(KEY);
    }

    @Test
    void anUploadGivenUpOnIsAborted() {
        bigFile();
        new ZoomFileServer("v", numbered(10)).cut(2, 2, 2, 2);
        ArchiveItem earlier = new ArchiveItem();
        earlier.setRuleId(RULE);
        earlier.setFileId("v");
        earlier.setStatus(ArchiveItem.FAILED);
        earlier.setAttempts(ArchiveRunner.MAX_ATTEMPTS - 1);
        stored.put("v", earlier);

        runner.run(rule(), "worker");

        ArchiveItem item = stored.get("v");
        assertThat(item.getAttempts()).isEqualTo(ArchiveRunner.MAX_ATTEMPTS);
        assertThat(item.getUploadId()).isNull();
        assertThat(destination.aborted).containsExactly("upload-1");
    }

    @Test
    void anUploadOpenedForAnotherPlaceIsDiscardedAndTheFileStartsOver() {
        bigFile();
        new ZoomFileServer("v", numbered(10));
        destination.uploads.put("old-1", new TreeMap<>());
        ArchiveItem earlier = new ArchiveItem();
        earlier.setRuleId(RULE);
        earlier.setFileId("v");
        earlier.setStatus(ArchiveItem.COPYING);
        earlier.setAttempts(0);
        earlier.setUploadId("old-1");
        earlier.setDestinationConnectionId(DESTINATION);
        earlier.setDestinationBucket("bucket");
        earlier.setDestinationKey("old-prefix/Speaker view.mp4");
        stored.put("v", earlier);

        runner.run(rule(), "worker");

        assertThat(destination.aborted).containsExactly("old-1");
        assertThat(destination.completedBytes.get(KEY)).isEqualTo(numbered(10));
        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.COPIED);
    }

    @Test
    void onlyTheNetworkAndUnansweredServicesAreRetried() {
        assertThat(ArchiveRunner.isTransient(new IOException("Connection reset"), zoomSource))
                .isTrue();
        assertThat(ArchiveRunner.isTransient(new ZoomApiException(503, null, "busy"), zoomSource))
                .isTrue();
        assertThat(ArchiveRunner.isTransient(new ZoomApiException(429, null, "slow down"), zoomSource))
                .isTrue();
        assertThat(ArchiveRunner.isTransient(new ZoomApiException(404, null, "gone"), zoomSource))
                .isFalse();
        assertThat(ArchiveRunner.isTransient(new ArchiveRunner.SizeMismatchException("x"), zoomSource))
                .isFalse();
        assertThat(ArchiveRunner.isTransient(new IllegalStateException("bug"), zoomSource))
                .isFalse();
    }

    /**
     * Keeps each object's size; reads every byte it is given, as the SDK reads its length. Multipart
     * uploads keep their parts until completed or aborted, as S3 does.
     */
    private static final class FakeDestination implements ArchiveDestination {
        final Map<String, Long> objects = new HashMap<>();
        final Map<String, TreeMap<Integer, byte[]>> uploads = new HashMap<>();
        final List<String> aborted = new ArrayList<>();
        final List<String> started = new ArrayList<>();
        Long reportSize;
        int puts;
        private int nextUpload;

        @Override
        public void put(String key, InputStream content, long length, String contentType) {
            puts++;
            try {
                byte[] read = content.readNBytes((int) length);
                if (read.length != length) {
                    throw new IllegalStateException("short body");
                }
                objects.put(key, (long) read.length);
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        @Override
        public OptionalLong sizeOf(String key) {
            Long size = objects.get(key);
            if (size == null) {
                return OptionalLong.empty();
            }
            return OptionalLong.of(reportSize != null ? reportSize : size);
        }

        @Override
        public void delete(String key) {
            objects.remove(key);
        }

        @Override
        public String startUpload(String key, String contentType) {
            String id = "upload-" + (++nextUpload);
            uploads.put(id, new TreeMap<>());
            started.add(id);
            return id;
        }

        @Override
        public Optional<List<UploadedPart>> uploadedParts(String key, String uploadId) {
            TreeMap<Integer, byte[]> parts = uploads.get(uploadId);
            if (parts == null) {
                return Optional.empty();
            }
            return Optional.of(parts.entrySet().stream()
                    .map(e -> new UploadedPart(e.getKey(), "etag-" + e.getKey(), e.getValue().length))
                    .toList());
        }

        @Override
        public String uploadPart(String key, String uploadId, int partNumber, byte[] bytes) {
            uploads.get(uploadId).put(partNumber, bytes.clone());
            return "etag-" + partNumber;
        }

        @Override
        public void completeUpload(String key, String uploadId, List<MultipartPart> parts) {
            TreeMap<Integer, byte[]> held = uploads.remove(uploadId);
            long size = 0;
            for (MultipartPart part : parts) {
                byte[] bytes = held.get(part.partNumber());
                if (bytes == null || !part.eTag().equals("etag-" + part.partNumber())) {
                    throw new IllegalStateException("completed with a part the upload does not hold");
                }
                size += bytes.length;
            }
            objects.put(key, size);
            completedBytes.put(key, concat(held, parts));
        }

        final Map<String, byte[]> completedBytes = new HashMap<>();

        private static byte[] concat(TreeMap<Integer, byte[]> held, List<MultipartPart> parts) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            for (MultipartPart part : parts) {
                out.writeBytes(held.get(part.partNumber()));
            }
            return out.toByteArray();
        }

        @Override
        public void abortUpload(String key, String uploadId) {
            uploads.remove(uploadId);
            aborted.add(uploadId);
        }
    }
}
