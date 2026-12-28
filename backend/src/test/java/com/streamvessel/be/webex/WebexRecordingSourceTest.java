package com.streamvessel.be.webex;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.SourceFile;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.archive.ArchiveItem;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexApiException;
import com.streamvessel.be.webex.api.WebexDownload;
import com.streamvessel.be.webex.api.WebexRecording;
import com.streamvessel.be.webex.api.WebexRecordingPage;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.io.ByteArrayInputStream;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/** Webex as an archive source: windows, the details phase, fresh links, and the recycle bin. */
class WebexRecordingSourceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final Instant START = Instant.parse("2026-10-20T12:00:00Z");

    private final WebexApi api = mock(WebexApi.class);
    private final WebexTokenService tokens = mock(WebexTokenService.class);
    private final WebexRecordingSource source = new WebexRecordingSource(
            new WebexClient(tokens, api),
            api,
            tokens,
            Clock.fixed(NOW, ZoneOffset.UTC),
            OptionalBean.none(CompanyWebex.class));

    @BeforeEach
    void setUp() {
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setGrantKind("personal");
        grant.setTimeZone("UTC");
        when(tokens.grant(SOURCE)).thenReturn(grant);
        when(tokens.kindOf(SOURCE)).thenReturn(WebexKind.PERSONAL);
        when(tokens.accessToken(SOURCE)).thenReturn("tok");
    }

    private static WebexRecording recording(String video, String transcript) {
        return new WebexRecording(
                "r1",
                "m1",
                "Weekly sync",
                START,
                START,
                "ann@corp.test",
                "MP4",
                600,
                10,
                "available",
                video,
                null,
                transcript,
                null);
    }

    private static WebexDownload download(int status, long length, String range) {
        return new WebexDownload(status, new ByteArrayInputStream(new byte[0]), null, length, range, () -> {});
    }

    private static ArchiveRule rule() {
        ArchiveRule rule = new ArchiveRule();
        rule.setSourceConnectionId(SOURCE);
        return rule;
    }

    @Test
    void theWalkListsInWindowsWebexAcceptsAndAsksForNoDetails() {
        List<Instant> froms = new ArrayList<>();
        when(api.listRecordings(eq("tok"), isNull(), any(), any(), anyInt(), anyBoolean(), isNull()))
                .thenAnswer(call -> {
                    Instant from = call.getArgument(2);
                    Instant to = call.getArgument(3);
                    froms.add(from);
                    assertThat(Duration.between(from, to)).isLessThanOrEqualTo(Duration.ofDays(30));
                    boolean covers = !START.isBefore(from) && START.isBefore(to);
                    return new WebexRecordingPage(covers ? List.of(recording(null, null)) : List.of(), null);
                });
        List<SourceRecording> seen = new ArrayList<>();

        source.walk(rule(), LocalDate.parse("2026-09-01"), LocalDate.parse("2026-10-31"), Instant.EPOCH, seen::add);

        assertThat(froms).hasSize(3);
        assertThat(seen).singleElement().satisfies(r -> {
            assertThat(r.complete()).isFalse();
            assertThat(r.files()).extracting(SourceFile::id).containsExactly("r1/video");
        });
        verify(api, never()).getRecording(any(), any(), any());
    }

    @Test
    void theDetailsLinksServeTheSizeProbeAndTheDownloadWithoutAskingAgain() {
        when(api.getRecording("tok", null, "r1")).thenReturn(recording("https://cdn.test/v", "https://cdn.test/t"));
        when(api.openDownload(eq("https://cdn.test/t"), any())).thenReturn(download(206, 1, "bytes 0-0/42"));
        SourceRecording listed = new SourceRecording("me", "r1", START, "2026/10/", "f", List.of(), false, null);

        SourceRecording full = source.details(SOURCE, listed);
        SourceFile transcript = full.files().stream()
                .filter(f -> f.id().equals("r1/transcript"))
                .findFirst()
                .orElseThrow();
        long size = source.size(SOURCE, full, transcript);
        source.open(SOURCE, full, transcript, null);

        assertThat(full.complete()).isTrue();
        assertThat(full.fetchedAt()).isEqualTo(NOW);
        assertThat(size).isEqualTo(42);
        verify(api, times(1)).getRecording(any(), any(), any());
    }

    @Test
    void aStaleOrRefusedLinkIsAskedForOnceMore() {
        when(api.getRecording("tok", null, "r1")).thenReturn(recording("https://cdn.test/new", null));
        when(api.openDownload(eq("https://cdn.test/old"), any()))
                .thenThrow(new WebexApiException(403, null, "expired"));
        when(api.openDownload(eq("https://cdn.test/new"), any())).thenReturn(download(200, 10, null));
        SourceFile video =
                new SourceFile("r1/video", "Recording.mp4", "VIDEO", 10, START, "video/mp4", "https://cdn.test/old");
        SourceRecording fresh = new SourceRecording("me", "r1", START, "", "f", List.of(video), true, NOW);
        SourceRecording stale =
                new SourceRecording("me", "r1", START, "", "f", List.of(video), true, NOW.minus(Duration.ofHours(2)));

        source.open(SOURCE, fresh, video, null);
        source.open(SOURCE, stale, video, null);

        verify(api, times(1)).openDownload(eq("https://cdn.test/old"), any());
        verify(api, times(2)).openDownload(eq("https://cdn.test/new"), any());
    }

    @Test
    void aRefusedDownloadIsTheLinksFailureNeverALostGrant() {
        when(api.getRecording("tok", null, "r1")).thenReturn(recording("https://cdn.test/v", null));
        when(api.openDownload(any(), any())).thenThrow(new WebexApiException(401, null, "refused"));
        SourceFile video =
                new SourceFile("r1/video", "Recording.mp4", "VIDEO", 10, START, "video/mp4", "https://cdn.test/v");
        SourceRecording full = new SourceRecording("me", "r1", START, "", "f", List.of(video), true, NOW);

        assertThatThrownBy(() -> source.open(SOURCE, full, video, null))
                .isInstanceOfSatisfying(
                        WebexApiException.class, e -> assertThat(e.status()).isEqualTo(401));
        verify(tokens, never()).refresh(any(), any());
    }

    @Test
    void theRecycleBinTakesAGoneRecordingAsMovedAndReportsNoFiles() {
        ArchiveItem item = new ArchiveItem();
        item.setSourceUserId("me");
        item.setRecordingId("r1");
        doThrow(new WebexApiException(404, null, "gone")).when(api).moveToRecycleBin("tok", null, "r1");
        when(api.getRecording("tok", null, "r1")).thenThrow(new WebexApiException(404, null, "gone"));

        source.trash(SOURCE, item);

        assertThat(source.currentFileIds(SOURCE, item)).isEmpty();
    }

    @Test
    void deleteMovesTheRecordingToTheRecycleBinThenPurgesIt() {
        ArchiveItem item = new ArchiveItem();
        item.setSourceUserId("me");
        item.setRecordingId("r1");

        source.delete(SOURCE, item);

        InOrder order = inOrder(api);
        order.verify(api).moveToRecycleBin("tok", null, "r1");
        order.verify(api).purge("tok", null, "r1");
    }

    @Test
    void aRecordingAlreadyGoneCountsAsDeleted() {
        ArchiveItem item = new ArchiveItem();
        item.setSourceUserId("me");
        item.setRecordingId("r1");
        doThrow(new WebexApiException(404, null, "gone")).when(api).moveToRecycleBin("tok", null, "r1");
        doThrow(new WebexApiException(404, null, "gone")).when(api).purge("tok", null, "r1");

        source.delete(SOURCE, item);

        verify(api).purge("tok", null, "r1");
    }

    @Test
    void aRefusedPurgeIsAFailure() {
        ArchiveItem item = new ArchiveItem();
        item.setSourceUserId("me");
        item.setRecordingId("r1");
        doThrow(new WebexApiException(500, null, "down")).when(api).purge("tok", null, "r1");

        assertThatThrownBy(() -> source.delete(SOURCE, item)).isInstanceOf(WebexApiException.class);
    }

    @Test
    void theCurrentFilesAreEveryLinkWebexOffers() {
        ArchiveItem item = new ArchiveItem();
        item.setSourceUserId("me");
        item.setRecordingId("r1");
        when(api.getRecording("tok", null, "r1")).thenReturn(recording("https://cdn.test/v", "https://cdn.test/t"));

        assertThat(source.currentFileIds(SOURCE, item))
                .hasValueSatisfying(ids -> assertThat(ids).containsExactly("r1/video", "r1/transcript"));
    }
}
