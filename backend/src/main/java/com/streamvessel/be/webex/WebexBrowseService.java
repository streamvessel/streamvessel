package com.streamvessel.be.webex;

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
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexDownload;
import com.streamvessel.be.webex.api.WebexPerson;
import com.streamvessel.be.webex.api.WebexRecording;
import com.streamvessel.be.webex.api.WebexRecordingPage;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * What the Explorer browses on a Webex connection: hosts, years, months, recordings and their
 * files, named by {@link WebexNaming}, and the actions on them (view, recycle bin, restore).
 *
 * A user is {@code me} on a personal connection and a host's email on a company one, since Webex
 * names another host by email ({@code hostEmail}). A month is listed in windows of at most
 * {@link WebexApi#MAX_WINDOW_DAYS}, because Webex refuses a {@code from}/{@code to} more than 30 days apart.
 */
@Service
public class WebexBrowseService implements RecordingBrowseService {

    public static final String ME = "me";

    private final S3ConnectionService connections;
    private final WebexTokenService tokens;
    private final WebexClient webex;
    private final WebexApi api;
    private final WebexPageTokens pageTokens;
    private final Clock clock;
    private final SpacedCalls spacedCalls;
    private final MonthProbeProperties monthProbe;
    private final ObjectProvider<CompanyWebex> company;

    public WebexBrowseService(
            S3ConnectionService connections,
            WebexTokenService tokens,
            WebexClient webex,
            WebexApi api,
            WebexPageTokens pageTokens,
            Clock clock,
            SpacedCalls spacedCalls,
            MonthProbeProperties monthProbe,
            ObjectProvider<CompanyWebex> company) {
        this.connections = connections;
        this.tokens = tokens;
        this.webex = webex;
        this.api = api;
        this.pageTokens = pageTokens;
        this.clock = clock;
        this.spacedCalls = spacedCalls;
        this.monthProbe = monthProbe;
        this.company = company;
    }

    /** The caller's own Webex connection: 404 when missing or another user's, 400 when not Webex. */
    public S3ConnectionEntity requireWebex(Long userId, UUID connectionId) {
        S3ConnectionEntity connection = connections.getConnection(userId, connectionId);
        if (Connector.orDefault(connection.getConnector()) != Connector.WEBEX) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "That is not a Webex connection");
        }
        return connection;
    }

    /**
     * What a request reaches: the host email to pass to Webex (null for the connecting user) and the
     * zone names are made in, both from the one grant row the request reads.
     */
    private record Scope(String host, ZoneId zone) {}

    private Scope authorize(Long userId, UUID connectionId, String user) {
        requireWebex(userId, connectionId);
        OAuthConnectionToken grant = tokens.grant(connectionId);
        return new Scope(
                hostEmail(WebexKind.fromWireName(grant.getGrantKind()), user),
                RecordingNames.zone(grant.getTimeZone()));
    }

    @Override
    public UsersResponse users(Long userId, UUID connectionId, String pageToken) {
        requireWebex(userId, connectionId);
        if (tokens.kindOf(connectionId) == WebexKind.PERSONAL) {
            WebexPerson me = webex.call(connectionId, (api, token) -> api.me(token));
            return new UsersResponse(List.of(new RecordingUserDto(ME, me.email(), me.displayName())), null);
        }
        return company.getObject().users(connectionId, pageToken);
    }

    /**
     * From the year the connecting user's Webex account was made to this year, newest first. For
     * another host the connecting user's is used: Webex does not say when a host joined by email.
     */
    @Override
    public YearsResponse years(Long userId, UUID connectionId, String user) {
        ZoneId zone = authorize(userId, connectionId, user).zone();
        WebexPerson me = webex.call(connectionId, (api, token) -> api.me(token));
        int thisYear = LocalDate.now(clock.withZone(zone)).getYear();
        int first = me.created() == null ? thisYear : me.created().atZone(zone).getYear();
        List<Integer> years = new ArrayList<>();
        for (int year = thisYear; year >= Math.min(first, thisYear); year--) {
            years.add(year);
        }
        return new YearsResponse(years);
    }

    /** Months of {@code year} with at least one recording, newest first; each count is at most 100. */
    @Override
    public MonthsResponse months(Long userId, UUID connectionId, String user, int year, boolean trash) {
        Scope scope = authorize(userId, connectionId, user);
        String host = scope.host();
        ZoneId zone = scope.zone();
        YearMonth now = YearMonth.now(clock.withZone(zone));
        List<YearMonth> candidates = new ArrayList<>();
        for (int month = 12; month >= 1; month--) {
            YearMonth candidate = YearMonth.of(year, month);
            if (!candidate.isAfter(now)) {
                candidates.add(candidate);
            }
        }
        List<MonthWindow> probes = new ArrayList<>();
        for (YearMonth month : candidates) {
            for (Window window : windows(month, zone)) {
                probes.add(new MonthWindow(month, window));
            }
        }
        List<WebexRecordingPage> pages = spacedCalls.run(
                probes,
                monthProbe.webexInterval(),
                probe -> webex.call(
                        connectionId,
                        (api, token) -> api.listRecordings(
                                token,
                                host,
                                probe.window().from(),
                                probe.window().to(),
                                WebexApi.MAX_RECORDINGS,
                                trash,
                                null)));
        Map<YearMonth, Long> counts = new LinkedHashMap<>();
        candidates.forEach(month -> counts.put(month, 0L));
        for (int i = 0; i < probes.size(); i++) {
            counts.merge(probes.get(i).month(), (long) pages.get(i).recordings().size(), Long::sum);
        }
        List<MonthsResponse.Month> months = new ArrayList<>();
        counts.forEach((month, count) -> {
            if (count > 0) {
                months.add(new MonthsResponse.Month(month.getMonthValue(), Math.min(count, 100)));
            }
        });
        return new MonthsResponse(months);
    }

    /**
     * One page of the month's recordings. The page token carries which window of the month the
     * listing is in and Webex's own next link, so a page never spans two windows.
     */
    @Override
    public MeetingsResponse meetings(
            Long userId, UUID connectionId, String user, int year, int month, boolean trash, String pageToken) {
        Scope scope = authorize(userId, connectionId, user);
        String host = scope.host();
        if (month < 1 || month > 12) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "month must be 1 to 12");
        }
        ZoneId zone = scope.zone();
        List<Window> windows = windows(YearMonth.of(year, month), zone);
        Cursor cursor = Cursor.parse(
                pageToken == null || pageToken.isBlank() ? null : pageTokens.open(connectionId, pageToken),
                windows.size());
        Window window = windows.get(cursor.window());
        WebexRecordingPage page = webex.call(
                connectionId,
                (api, token) -> api.listRecordings(
                        token, host, window.from(), window.to(), WebexApi.MAX_RECORDINGS, trash, cursor.next()));
        List<MeetingDto> meetings = page.recordings().stream()
                .sorted(Comparator.comparing(WebexRecording::start, Comparator.nullsLast(Comparator.reverseOrder())))
                .map(r -> toDto(r, zone))
                .toList();
        String nextToken = page.next() != null
                ? pageTokens.seal(connectionId, new Cursor(cursor.window(), page.next()).plain())
                : cursor.window() + 1 < windows.size()
                        ? pageTokens.seal(connectionId, new Cursor(cursor.window() + 1, null).plain())
                        : null;
        return new MeetingsResponse(meetings, nextToken);
    }

    /** The recording with every file Webex offers a link for: its folder's contents. */
    @Override
    public MeetingDto meeting(Long userId, UUID connectionId, String user, String recordingId) {
        Scope scope = authorize(userId, connectionId, user);
        return toDto(fetch(connectionId, scope.host(), recordingId), scope.zone());
    }

    /** The file's temporary direct link; it lives a few hours and needs no token. */
    @Override
    public String fileLink(Long userId, UUID connectionId, String user, String recordingId, String fileId) {
        String host = authorize(userId, connectionId, user).host();
        return readyFile(fetch(connectionId, host, recordingId), fileId).link();
    }

    @Override
    public NamedRecordingDownload fileContent(
            Long userId, UUID connectionId, String user, String recordingId, String fileId, String range) {
        String host = authorize(userId, connectionId, user).host();
        WebexNaming.File file = readyFile(fetch(connectionId, host, recordingId), fileId);
        // The link is its own credential: opened without the token, so a refusal is never read as a lost grant.
        WebexDownload download = api.openDownload(file.link(), range);
        return new NamedRecordingDownload(
                file.name(),
                file.extension(),
                new RecordingDownload(
                        download.status(),
                        download.body(),
                        download.contentType(),
                        download.contentLength(),
                        download.contentRange(),
                        download.onClose()));
    }

    /** Moves a whole recording to the recycle bin: Webex has no way to trash one of its files. */
    @Override
    public void trashMeeting(Long userId, UUID connectionId, String user, String recordingId) {
        String host = authorize(userId, connectionId, user).host();
        requireId(recordingId);
        webex.run(connectionId, (api, token) -> api.moveToRecycleBin(token, host, recordingId));
    }

    public void restore(Long userId, UUID connectionId, String user, String recordingId) {
        String host = authorize(userId, connectionId, user).host();
        requireId(recordingId);
        webex.run(connectionId, (api, token) -> api.restore(token, host, recordingId));
    }

    /**
     * Null (the connecting user) by default. A personal connection reaches only its own user; a
     * company one, whichever {@link CompanyWebex#hostEmail} allows.
     */
    String hostEmail(WebexKind kind, String user) {
        String wanted = user == null || user.isBlank() ? ME : user.strip();
        if (ME.equals(wanted)) {
            return null;
        }
        if (kind == WebexKind.PERSONAL) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A personal Webex connection has only the user me");
        }
        return company.getObject().hostEmail(wanted);
    }

    public static MeetingDto toDto(WebexRecording recording, ZoneId zone) {
        String status = recording.available() ? "completed" : recording.status();
        Instant start = recording.start();
        Instant end = start == null ? null : start.plusSeconds(recording.durationSeconds());
        List<RecordingFileDto> files = WebexNaming.files(recording).stream()
                .map(f -> new RecordingFileDto(
                        f.id(),
                        f.name(),
                        f.extension().toUpperCase(),
                        f.kind(),
                        f.id(),
                        Math.max(f.size(), 0),
                        iso(start),
                        iso(end),
                        status))
                .toList();
        return new MeetingDto(
                recording.id(),
                0,
                recording.topic(),
                iso(start),
                (recording.durationSeconds() + 59) / 60,
                recording.hostEmail(),
                WebexNaming.folderName(recording, zone),
                Math.max(recording.sizeBytes(), 0),
                files);
    }

    WebexRecording fetch(UUID connectionId, String host, String recordingId) {
        requireId(recordingId);
        return webex.call(connectionId, (api, token) -> api.getRecording(token, host, recordingId));
    }

    private static WebexNaming.File readyFile(WebexRecording recording, String fileId) {
        WebexNaming.File file = WebexNaming.file(recording, fileId);
        if (file == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No such recording file");
        }
        if (!recording.available() || file.link() == null) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That recording cannot be downloaded now");
        }
        return file;
    }

    private static void requireId(String recordingId) {
        if (recordingId == null || recordingId.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "meeting is required");
        }
    }

    /** The month in the user's zone as windows Webex accepts, oldest first. */
    static List<Window> windows(YearMonth month, ZoneId zone) {
        List<Window> windows = new ArrayList<>();
        LocalDate end = month.atEndOfMonth().plusDays(1);
        for (LocalDate start = month.atDay(1); start.isBefore(end); start = start.plusDays(WebexApi.MAX_WINDOW_DAYS)) {
            LocalDate stop = start.plusDays(WebexApi.MAX_WINDOW_DAYS).isAfter(end)
                    ? end
                    : start.plusDays(WebexApi.MAX_WINDOW_DAYS);
            windows.add(new Window(
                    start.atStartOfDay(zone).toInstant(),
                    stop.atStartOfDay(zone).toInstant()));
        }
        return windows;
    }

    record Window(Instant from, Instant to) {}

    private record MonthWindow(YearMonth month, Window window) {}

    /** Where a listing of a month stands: its window, and Webex's next link inside it. */
    record Cursor(int window, String next) {

        /** A cursor from its opened page token; the first window for none. */
        static Cursor parse(String plain, int windows) {
            if (plain == null) {
                return new Cursor(0, null);
            }
            try {
                int newline = plain.indexOf('\n');
                int window = Integer.parseInt(newline < 0 ? plain : plain.substring(0, newline));
                String next = newline < 0 || newline == plain.length() - 1 ? null : plain.substring(newline + 1);
                if (window < 0 || window >= windows) {
                    throw new IllegalArgumentException("window");
                }
                return new Cursor(window, next);
            } catch (IllegalArgumentException e) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "pageToken is not valid");
            }
        }

        String plain() {
            return window + "\n" + (next == null ? "" : next);
        }
    }

    private static String iso(Instant instant) {
        return instant == null ? null : instant.toString();
    }
}
