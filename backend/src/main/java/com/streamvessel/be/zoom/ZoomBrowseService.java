package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.recording.NamedRecordingDownload;
import com.streamvessel.be.recording.RecordingBrowseService;
import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.recording.SpacedCalls;
import com.streamvessel.be.recording.dto.MeetingDto;
import com.streamvessel.be.recording.dto.MeetingsResponse;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.dto.RecordingFileDto;
import com.streamvessel.be.recording.dto.RecordingUserDto;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.recording.dto.YearsResponse;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.zoom.api.ZoomDownload;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomRecordingPage;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * What the Explorer browses on a Zoom connection: users, years, months, meetings and their files,
 * named by {@link ZoomNaming}, and the actions on them (view, trash, restore).
 */
@Service
public class ZoomBrowseService implements RecordingBrowseService {

    public static final String ME = "me";
    private static final int PAGE_SIZE = 300;
    private static final Duration ZONE_TTL = Duration.ofHours(1);
    private static final int ZONE_CACHE_MAX = 2000;

    private final S3ConnectionService connections;
    private final ZoomTokenService tokens;
    private final ZoomClient zoom;
    private final Clock clock;
    private final SpacedCalls spacedCalls;
    private final MonthProbeProperties monthProbe;
    private final ObjectProvider<CompanyZoom> company;
    private final Map<String, CachedZone> zones = new ConcurrentHashMap<>();

    public ZoomBrowseService(
            S3ConnectionService connections,
            ZoomTokenService tokens,
            ZoomClient zoom,
            Clock clock,
            SpacedCalls spacedCalls,
            MonthProbeProperties monthProbe,
            ObjectProvider<CompanyZoom> company) {
        this.connections = connections;
        this.tokens = tokens;
        this.zoom = zoom;
        this.clock = clock;
        this.spacedCalls = spacedCalls;
        this.monthProbe = monthProbe;
        this.company = company;
    }

    /** The caller's own Zoom connection: 404 when missing or another user's, 400 when not Zoom. */
    public S3ConnectionEntity requireZoom(Long userId, UUID connectionId) {
        S3ConnectionEntity connection = connections.getConnection(userId, connectionId);
        if (Connector.orDefault(connection.getConnector()) != Connector.ZOOM) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "That is not a Zoom connection");
        }
        return connection;
    }

    /** The Zoom user to ask for, once the connection is known to be the caller's own Zoom one. */
    private String authorize(Long userId, UUID connectionId, String user) {
        requireZoom(userId, connectionId);
        return zoomUser(connectionId, user);
    }

    @Override
    public UsersResponse users(Long userId, UUID connectionId, String pageToken) {
        requireZoom(userId, connectionId);
        if (tokens.kindOf(connectionId) == ZoomKind.PERSONAL) {
            ZoomUser me = zoom.call(connectionId, (api, token) -> api.getUser(token, ME));
            return new UsersResponse(List.of(new RecordingUserDto(ME, me.email(), me.name())), null);
        }
        return company.getObject().users(connectionId, pageToken);
    }

    /** From the year the Zoom user was created to this year, newest first. */
    @Override
    public YearsResponse years(Long userId, UUID connectionId, String user) {
        String zoomUser = authorize(userId, connectionId, user);
        ZoomUser profile = zoom.call(connectionId, (api, token) -> api.getUser(token, zoomUser));
        ZoneId zone = RecordingNames.zone(profile.timezone());
        remember(connectionId, zoomUser, zone);
        int thisYear = LocalDate.now(clock.withZone(zone)).getYear();
        int first = profile.createdAt() == null
                ? thisYear
                : profile.createdAt().atZone(zone).getYear();
        List<Integer> years = new ArrayList<>();
        for (int year = thisYear; year >= Math.min(first, thisYear); year--) {
            years.add(year);
        }
        return new YearsResponse(years);
    }

    /** Months of {@code year} with at least one recording, newest first; one probe per month. */
    @Override
    public MonthsResponse months(Long userId, UUID connectionId, String user, int year, boolean trash) {
        String zoomUser = authorize(userId, connectionId, user);
        if (trash) {
            return trashMonths(trashedMeetings(connectionId, zoomUser), year);
        }
        // Zoom's from and to are UTC dates.
        YearMonth now = YearMonth.now(clock.withZone(ZoneOffset.UTC));
        List<YearMonth> candidates = new ArrayList<>();
        for (int month = 12; month >= 1; month--) {
            YearMonth candidate = YearMonth.of(year, month);
            if (!candidate.isAfter(now)) {
                candidates.add(candidate);
            }
        }
        if (candidates.isEmpty()) {
            return new MonthsResponse(List.of());
        }
        ZoomUser profile = zoom.call(connectionId, (api, token) -> api.getUser(token, zoomUser));
        Duration interval = profile.licensed() ? monthProbe.zoomLicensedInterval() : monthProbe.zoomBasicInterval();
        List<ZoomRecordingPage> pages = spacedCalls.run(
                candidates,
                interval,
                month -> zoom.call(
                        connectionId,
                        (api, token) ->
                                api.listRecordings(token, zoomUser, month.atDay(1), month.atEndOfMonth(), 1, null)));
        List<MonthsResponse.Month> months = new ArrayList<>();
        for (int i = 0; i < candidates.size(); i++) {
            ZoomRecordingPage page = pages.get(i);
            long count = Math.max(page.totalRecords(), page.meetings().size());
            if (count > 0) {
                months.add(new MonthsResponse.Month(candidates.get(i).getMonthValue(), count));
            }
        }
        return new MonthsResponse(months);
    }

    @Override
    public MeetingsResponse meetings(
            Long userId, UUID connectionId, String user, int year, int month, boolean trash, String pageToken) {
        String zoomUser = authorize(userId, connectionId, user);
        if (month < 1 || month > 12) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "month must be 1 to 12");
        }
        ZoneId zone = zone(connectionId, zoomUser);
        YearMonth window = YearMonth.of(year, month);
        List<ZoomMeeting> found;
        String nextPageToken;
        if (trash) {
            found = trashedMeetings(connectionId, zoomUser).stream()
                    .filter(m -> window.equals(startMonth(m)))
                    .toList();
            nextPageToken = null;
        } else {
            ZoomRecordingPage page = zoom.call(
                    connectionId,
                    (api, token) -> api.listRecordings(
                            token, zoomUser, window.atDay(1), window.atEndOfMonth(), PAGE_SIZE, pageToken));
            found = page.meetings();
            nextPageToken = page.nextPageToken();
        }
        List<MeetingDto> meetings = found.stream()
                .sorted(Comparator.comparing(ZoomMeeting::startTime, Comparator.nullsLast(Comparator.reverseOrder())))
                .map(m -> toDto(m, zone))
                .toList();
        return new MeetingsResponse(meetings, nextPageToken);
    }

    private static MonthsResponse trashMonths(List<ZoomMeeting> trashed, int year) {
        Map<Integer, Long> counts = new TreeMap<>(Comparator.reverseOrder());
        for (ZoomMeeting meeting : trashed) {
            YearMonth start = startMonth(meeting);
            if (start != null && start.getYear() == year) {
                counts.merge(start.getMonthValue(), 1L, Long::sum);
            }
        }
        return new MonthsResponse(counts.entrySet().stream()
                .map(e -> new MonthsResponse.Month(e.getKey(), e.getValue()))
                .toList());
    }

    /** The month a meeting started in, in UTC. */
    private static YearMonth startMonth(ZoomMeeting meeting) {
        return meeting.startTime() == null
                ? null
                : YearMonth.from(meeting.startTime().atZone(ZoneOffset.UTC));
    }

    /** Every trashed meeting, with both its files trashed with it and those trashed one at a time. */
    private List<ZoomMeeting> trashedMeetings(UUID connectionId, String zoomUser) {
        Map<String, ZoomMeeting> byUuid = new LinkedHashMap<>();
        readAll(
                byUuid,
                pageToken -> zoom.call(
                        connectionId, (api, token) -> api.listTrashedMeetings(token, zoomUser, PAGE_SIZE, pageToken)));
        readAll(
                byUuid,
                pageToken -> zoom.call(
                        connectionId, (api, token) -> api.listTrashedFiles(token, zoomUser, PAGE_SIZE, pageToken)));
        return List.copyOf(byUuid.values());
    }

    /** Stops at a page token Zoom has already given, so a repeating token cannot loop forever. */
    private static void readAll(Map<String, ZoomMeeting> byUuid, Function<String, ZoomRecordingPage> listing) {
        Set<String> seen = new HashSet<>();
        String pageToken = null;
        do {
            ZoomRecordingPage page = listing.apply(pageToken);
            page.meetings().forEach(m -> byUuid.merge(m.uuid(), m, ZoomMeeting::withFilesOf));
            pageToken = page.nextPageToken();
        } while (pageToken != null && seen.add(pageToken));
    }

    @Override
    public MeetingDto meeting(Long userId, UUID connectionId, String user, String meetingUuid) {
        String zoomUser = authorize(userId, connectionId, user);
        ZoomMeeting meeting = fetchMeeting(connectionId, meetingUuid);
        return toDto(meeting, zone(connectionId, zoomUser));
    }

    /** The signed CDN link Zoom redirects the file's download to. The token never leaves here. */
    @Override
    public String fileLink(Long userId, UUID connectionId, String user, String meetingUuid, String fileId) {
        authorize(userId, connectionId, user);
        ZoomFile file = completedFile(fetchMeeting(connectionId, meetingUuid), fileId);
        return zoom.call(connectionId, (api, token) -> api.resolveDownload(token, file.downloadUrl()))
                .toString();
    }

    @Override
    public NamedRecordingDownload fileContent(
            Long userId, UUID connectionId, String user, String meetingUuid, String fileId, String range) {
        String zoomUser = authorize(userId, connectionId, user);
        ZoomMeeting meeting = fetchMeeting(connectionId, meetingUuid);
        ZoomFile file = completedFile(meeting, fileId);
        String name = ZoomNaming.fileNames(meeting.files(), zone(connectionId, zoomUser))
                .get(file.id());
        ZoomDownload download =
                zoom.call(connectionId, (api, token) -> api.openDownload(token, file.downloadUrl(), range));
        return new NamedRecordingDownload(
                name,
                ZoomNaming.extension(file),
                new RecordingDownload(
                        download.status(),
                        download.body(),
                        download.contentType(),
                        download.contentLength(),
                        download.contentRange(),
                        download.onClose()));
    }

    public void trashFile(Long userId, UUID connectionId, String user, String meetingUuid, String fileId) {
        authorize(userId, connectionId, user);
        zoom.run(connectionId, (api, token) -> api.trashFile(token, meetingUuid, fileId));
    }

    @Override
    public void trashMeeting(Long userId, UUID connectionId, String user, String meetingUuid) {
        authorize(userId, connectionId, user);
        zoom.run(connectionId, (api, token) -> api.trashMeeting(token, meetingUuid));
    }

    public void restore(Long userId, UUID connectionId, String user, String meetingUuid, String fileId) {
        authorize(userId, connectionId, user);
        if (fileId == null || fileId.isBlank()) {
            zoom.run(connectionId, (api, token) -> api.recoverMeeting(token, meetingUuid));
        } else {
            zoom.run(connectionId, (api, token) -> api.recoverFile(token, meetingUuid, fileId));
        }
    }

    /**
     * {@code me} by default. A personal connection reaches only its own user; a company one any
     * user of the account, named by Zoom user id or by email (Zoom takes either wherever it takes a
     * user id), passed on as given and checked by Zoom itself, whose 404 becomes ours.
     */
    public String zoomUser(UUID connectionId, String user) {
        String wanted = user == null || user.isBlank() ? ME : user.strip();
        if (tokens.kindOf(connectionId) == ZoomKind.PERSONAL && !ME.equals(wanted)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A personal Zoom connection has only the user me");
        }
        return wanted;
    }

    /** The Zoom user's zone: the connecting user's is stored with the grant, others' are asked for. */
    public ZoneId zone(UUID connectionId, String zoomUser) {
        if (ME.equals(zoomUser)) {
            OAuthConnectionToken grant = tokens.grant(connectionId);
            return RecordingNames.zone(grant.getTimeZone());
        }
        CachedZone cached = zones.get(key(connectionId, zoomUser));
        if (cached != null && cached.until().isAfter(clock.instant())) {
            return cached.zone();
        }
        ZoomUser profile = zoom.call(connectionId, (api, token) -> api.getUser(token, zoomUser));
        ZoneId zone = RecordingNames.zone(profile.timezone());
        remember(connectionId, zoomUser, zone);
        return zone;
    }

    public static MeetingDto toDto(ZoomMeeting meeting, ZoneId zone) {
        Map<String, String> names = ZoomNaming.fileNames(meeting.files(), zone);
        List<RecordingFileDto> files = meeting.files().stream()
                .filter(f -> f.id() != null)
                .map(f -> new RecordingFileDto(
                        f.id(),
                        names.get(f.id()),
                        f.fileType(),
                        ZoomNaming.kind(f),
                        f.recordingType(),
                        f.fileSize(),
                        iso(f.recordingStart()),
                        iso(f.recordingEnd()),
                        f.status()))
                .toList();
        return new MeetingDto(
                meeting.uuid(),
                meeting.id(),
                meeting.topic(),
                iso(meeting.startTime()),
                meeting.duration(),
                meeting.hostEmail(),
                ZoomNaming.folderName(meeting, zone),
                meeting.totalSize(),
                files);
    }

    private ZoomMeeting fetchMeeting(UUID connectionId, String meetingUuid) {
        if (meetingUuid == null || meetingUuid.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "meeting is required");
        }
        return zoom.call(connectionId, (api, token) -> api.getMeetingRecordings(token, meetingUuid));
    }

    private static ZoomFile completedFile(ZoomMeeting meeting, String fileId) {
        ZoomFile file = meeting.files().stream()
                .filter(f -> fileId != null && fileId.equals(f.id()))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "No such recording file"));
        if (!file.completed() || file.downloadUrl() == null) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That recording is not ready yet");
        }
        return file;
    }

    private void remember(UUID connectionId, String zoomUser, ZoneId zone) {
        if (ME.equals(zoomUser)) {
            return;
        }
        if (zones.size() >= ZONE_CACHE_MAX) {
            zones.clear();
        }
        zones.put(
                key(connectionId, zoomUser),
                new CachedZone(zone, clock.instant().plus(ZONE_TTL)));
    }

    private static String key(UUID connectionId, String zoomUser) {
        return connectionId + "/" + zoomUser;
    }

    private static String iso(Instant instant) {
        return instant == null ? null : instant.toString();
    }

    private record CachedZone(ZoneId zone, Instant until) {}
}
