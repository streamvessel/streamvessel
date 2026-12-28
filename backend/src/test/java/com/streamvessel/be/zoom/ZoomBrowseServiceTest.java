package com.streamvessel.be.zoom;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.recording.SpacedCalls;
import com.streamvessel.be.recording.dto.MeetingsResponse;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomRecordingPage;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ZoomBrowseServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final ZoomTokenService tokens = mock(ZoomTokenService.class);
    private final ZoomApi api = mock(ZoomApi.class);
    private final List<Duration> waits = new CopyOnWriteArrayList<>();
    private final CompanyZoom company = mock(CompanyZoom.class);
    private final ZoomBrowseService service = new ZoomBrowseService(
            connections,
            tokens,
            new ZoomClient(tokens, api),
            Clock.fixed(NOW, ZoneOffset.UTC),
            new SpacedCalls(waits::add),
            new MonthProbeProperties(Duration.ofSeconds(2), Duration.ofMillis(150), Duration.ZERO),
            OptionalBean.of(CompanyZoom.class, company));

    @BeforeEach
    void setUp() {
        S3ConnectionEntity zoom = new S3ConnectionEntity();
        zoom.setId(CID);
        zoom.setConnector(Connector.ZOOM);
        when(connections.getConnection(1L, CID)).thenReturn(zoom);
        when(tokens.accessToken(CID)).thenReturn("tok");
        when(tokens.kindOf(CID)).thenReturn(ZoomKind.COMPANY);
    }

    // The frontend roots a company connection at users' emails; Zoom accepts one as the user id.
    @Test
    void aCompanyUserNamedByEmailIsPassedToZoomAsGivenAndItsZoneCachedUnderIt() {
        when(api.getUser("tok", "ann@corp.test"))
                .thenReturn(new ZoomUser("u1", "ann@corp.test", null, null, null, "Europe/Berlin", null, "acc"));
        ZoomMeeting meeting = new ZoomMeeting(
                "m==",
                1,
                "Weekly sync",
                Instant.parse("2026-10-20T12:00:00Z"),
                30,
                "u1",
                null,
                10,
                List.of(new ZoomFile("f", "MP4", "MP4", "speaker_view", 10, null, null, "completed", null)));
        when(api.listRecordings(eq("tok"), eq("ann@corp.test"), any(), any(), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(List.of(meeting), null, 1));

        MeetingsResponse first = service.meetings(1L, CID, "ann@corp.test", 2026, 10, false, null);
        service.meetings(1L, CID, "ann@corp.test", 2026, 10, false, null);

        assertThat(first.meetings().getFirst().folderName()).isEqualTo("2026-10-20 14.00 Weekly sync");
        verify(api, times(2))
                .listRecordings(
                        "tok",
                        "ann@corp.test",
                        LocalDate.parse("2026-10-01"),
                        LocalDate.parse("2026-10-31"),
                        300,
                        null);
        verify(api, times(1)).getUser("tok", "ann@corp.test");
    }

    private void recordingsIn(int month, String zoneId, Integer planType) {
        when(api.getUser("tok", "ann@corp.test"))
                .thenReturn(new ZoomUser("u1", "ann@corp.test", null, null, null, zoneId, null, "acc", planType));
        when(api.listRecordings(eq("tok"), eq("ann@corp.test"), any(), any(), anyInt(), any()))
                .thenAnswer(call -> ((LocalDate) call.getArgument(2)).getMonthValue() == month
                        ? new ZoomRecordingPage(List.of(meeting("m==", OCTOBER, file("video"))), null, 2)
                        : new ZoomRecordingPage(List.of(), null, 0));
    }

    @Test
    void aLicensedUsersMonthsAreProbedAtTheLicensedIntervalAndOnlyMonthsWithRecordingsShow() {
        recordingsIn(10, "UTC", 2);

        MonthsResponse months = service.months(1L, CID, "ann@corp.test", 2026, false);

        assertThat(months.months()).extracting(MonthsResponse.Month::month).containsExactly(10);
        assertThat(waits).hasSize(9).containsOnly(Duration.ofMillis(150));
    }

    @Test
    void aBasicUserOrOneWithoutAPlanTypeIsProbedAtTheBasicInterval() {
        recordingsIn(10, "UTC", null);

        service.months(1L, CID, "ann@corp.test", 2026, false);

        assertThat(waits).hasSize(9).containsOnly(Duration.ofSeconds(2));
    }

    // Zoom's months are UTC ones: 03:00 UTC on 1 November is still 31 October in Los Angeles.
    @Test
    void theNewestMonthProbedIsUtcsNotTheUsers() {
        ZoomBrowseService lateEvening = new ZoomBrowseService(
                connections,
                tokens,
                new ZoomClient(tokens, api),
                Clock.fixed(Instant.parse("2026-11-01T03:00:00Z"), ZoneOffset.UTC),
                new SpacedCalls(waits::add),
                new MonthProbeProperties(Duration.ZERO, Duration.ZERO, Duration.ZERO),
                OptionalBean.of(CompanyZoom.class, company));
        recordingsIn(11, "America/Los_Angeles", 2);

        MonthsResponse months = lateEvening.months(1L, CID, "ann@corp.test", 2026, false);

        assertThat(months.months()).extracting(MonthsResponse.Month::month).containsExactly(11);
    }

    @Test
    void aYearWithNoMonthUpToNowAsksZoomNothing() {
        MonthsResponse months = service.months(1L, CID, "ann@corp.test", 2027, false);

        assertThat(months.months()).isEmpty();
        verify(api, never()).getUser(any(), any());
        verify(api, never()).listRecordings(any(), any(), any(), any(), anyInt(), any());
    }

    // Zoom lists a file trashed on its own apart from whole trashed meetings; without it, it cannot be restored.
    @Test
    void theTrashShowsAFileTrashedOnItsOwnUnderItsMeeting() {
        trashHolds(List.of(), List.of(meeting("m==", OCTOBER, file("timeline"))));

        MeetingsResponse trash = service.meetings(1L, CID, "ann@corp.test", 2026, 10, true, null);
        MonthsResponse months = service.months(1L, CID, "ann@corp.test", 2026, true);

        assertThat(trash.meetings())
                .singleElement()
                .satisfies(m -> assertThat(m.files()).extracting(f -> f.id()).containsExactly("timeline"));
        assertThat(months.months()).extracting(MonthsResponse.Month::month).containsExactly(10);
    }

    @Test
    void aMeetingInBothTrashListingsShowsOnceWithAllItsFiles() {
        trashHolds(List.of(meeting("m==", OCTOBER, file("video"))), List.of(meeting("m==", OCTOBER, file("timeline"))));

        MeetingsResponse trash = service.meetings(1L, CID, "ann@corp.test", 2026, 10, true, null);

        assertThat(trash.meetings())
                .singleElement()
                .satisfies(m ->
                        assertThat(m.files()).extracting(f -> f.id()).containsExactlyInAnyOrder("video", "timeline"));
    }

    // Zoom's trash takes no date range, so the month is picked out by each meeting's start.
    @Test
    void theTrashSortsMeetingsIntoTheMonthTheyStarted() {
        trashHolds(
                List.of(meeting("sep==", SEPTEMBER, file("video")), meeting("oct==", OCTOBER, file("video"))),
                List.of());

        MeetingsResponse october = service.meetings(1L, CID, "ann@corp.test", 2026, 10, true, null);
        MonthsResponse months = service.months(1L, CID, "ann@corp.test", 2026, true);

        assertThat(october.meetings()).extracting(m -> m.uuid()).containsExactly("oct==");
        assertThat(months.months()).extracting(MonthsResponse.Month::month).containsExactly(10, 9);
    }

    @Test
    void theTrashStopsWhenZoomRepeatsAPageToken() {
        when(api.getUser("tok", "ann@corp.test"))
                .thenReturn(new ZoomUser("u1", "ann@corp.test", null, null, null, "UTC", null, "a"));
        when(api.listTrashedMeetings(eq("tok"), eq("ann@corp.test"), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(List.of(meeting("m==", OCTOBER, file("video"))), "same", 1));
        when(api.listTrashedFiles(eq("tok"), eq("ann@corp.test"), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(List.of(), null, 0));

        MeetingsResponse trash = service.meetings(1L, CID, "ann@corp.test", 2026, 10, true, null);

        assertThat(trash.meetings()).hasSize(1);
        verify(api, times(2)).listTrashedMeetings(eq("tok"), eq("ann@corp.test"), anyInt(), any());
    }

    private void trashHolds(List<ZoomMeeting> wholeMeetings, List<ZoomMeeting> singleFiles) {
        when(api.getUser("tok", "ann@corp.test"))
                .thenReturn(new ZoomUser("u1", "ann@corp.test", null, null, null, "UTC", null, "a"));
        when(api.listTrashedMeetings(eq("tok"), eq("ann@corp.test"), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(wholeMeetings, null, wholeMeetings.size()));
        when(api.listTrashedFiles(eq("tok"), eq("ann@corp.test"), anyInt(), any()))
                .thenReturn(new ZoomRecordingPage(singleFiles, null, singleFiles.size()));
    }

    private static final Instant SEPTEMBER = Instant.parse("2026-09-14T09:00:00Z");
    private static final Instant OCTOBER = Instant.parse("2026-10-20T12:00:00Z");

    private static ZoomMeeting meeting(String uuid, Instant start, ZoomFile... files) {
        return new ZoomMeeting(uuid, 1, "Weekly sync", start, 30, "u1", null, 10, List.of(files));
    }

    private static ZoomFile file(String id) {
        return new ZoomFile(id, "MP4", "MP4", "speaker_view", 10, null, null, "completed", null);
    }

    @Test
    void aPersonalConnectionRefusesAnyUserButMe() {
        when(tokens.kindOf(CID)).thenReturn(ZoomKind.PERSONAL);

        assertThatThrownBy(() -> service.years(1L, CID, "ann@corp.test"))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verify(api, never()).getUser(any(), any());
        verifyNoInteractions(company);
    }

    @Test
    void aCompanyConnectionsUsersComeFromTheCompanyCode() {
        UsersResponse everyone = new UsersResponse(List.of(), "next");
        when(company.users(CID, "page")).thenReturn(everyone);

        assertThat(service.users(1L, CID, "page")).isSameAs(everyone);
    }
}
