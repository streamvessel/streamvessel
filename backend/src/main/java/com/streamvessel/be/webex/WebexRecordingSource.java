package com.streamvessel.be.webex;

import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.SourceFile;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.archive.ArchiveItem;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexApiException;
import com.streamvessel.be.webex.api.WebexDownload;
import com.streamvessel.be.webex.api.WebexRecording;
import com.streamvessel.be.webex.api.WebexRecordingPage;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

/**
 * Webex as an archive source. One Webex recording is one recording folder; its files are the ones
 * Webex offers temporary links for, keyed in the archive as {@code <recording id>/<video|audio|transcript>}.
 *
 * The walk lists recordings without their files' links (Webex's listing has none), so the runner
 * asks {@link #details} only for a recording it still has something to copy from; the details carry
 * the links, which every file of that recording then reuses while they are fresh. Webex trashes a
 * recording as a whole, so the runner moves one only when this rule copied every file Webex holds
 * for it ({@link #currentFileIds}).
 */
@Component
public class WebexRecordingSource implements RecordingSource {

    public static final Set<String> KINDS = Set.of("VIDEO", "AUDIO", "TRANSCRIPT");

    /** Webex's links last some hours; one older than this is asked for again before a download. */
    static final Duration LINKS_FRESH = Duration.ofHours(1);

    private final WebexClient webex;
    private final WebexApi api;
    private final WebexTokenService tokens;
    private final Clock clock;
    private final ObjectProvider<CompanyWebex> company;

    public WebexRecordingSource(
            WebexClient webex,
            WebexApi api,
            WebexTokenService tokens,
            Clock clock,
            ObjectProvider<CompanyWebex> company) {
        this.webex = webex;
        this.api = api;
        this.tokens = tokens;
        this.clock = clock;
        this.company = company;
    }

    @Override
    public Connector connector() {
        return Connector.WEBEX;
    }

    @Override
    public String displayName() {
        return "Webex";
    }

    @Override
    public boolean configured() {
        return tokens.configured();
    }

    @Override
    public Set<String> kinds() {
        return KINDS;
    }

    @Override
    public boolean personal(UUID connectionId) {
        return tokens.storedKind(connectionId) == WebexKind.PERSONAL;
    }

    @Override
    public boolean offered(UUID connectionId) {
        return tokens.offered(connectionId);
    }

    @Override
    public boolean offersCompanies() {
        return tokens.offers(WebexKind.COMPANY);
    }

    @Override
    public void walk(
            ArchiveRule rule, LocalDate from, LocalDate to, Instant notBefore, Consumer<SourceRecording> each) {
        UUID source = rule.getSourceConnectionId();
        OAuthConnectionToken grant = tokens.grant(source);
        WebexKind kind = WebexKind.fromWireName(grant.getGrantKind());
        ZoneId zone = RecordingNames.zone(grant.getTimeZone());
        Instant end = to.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        // Null lists the connecting user's own.
        List<String> hosts = kind == WebexKind.PERSONAL
                ? Collections.singletonList(null)
                : company.getObject().hosts(rule);
        for (String host : hosts) {
            for (LocalDate start = from; !start.isAfter(to); start = start.plusDays(WebexApi.MAX_WINDOW_DAYS)) {
                Instant windowFrom = start.atStartOfDay(ZoneOffset.UTC).toInstant();
                Instant windowTo = start.plusDays(WebexApi.MAX_WINDOW_DAYS)
                        .atStartOfDay(ZoneOffset.UTC)
                        .toInstant();
                Instant until = windowTo.isAfter(end) ? end : windowTo;
                String next = null;
                do {
                    String page = next;
                    WebexRecordingPage listed = webex.call(
                            source,
                            (a, token) -> a.listRecordings(
                                    token, host, windowFrom, until, WebexApi.MAX_RECORDINGS, false, page));
                    for (WebexRecording recording : listed.recordings()) {
                        if (!recording.available()
                                || recording.start() == null
                                || recording.start().isBefore(notBefore)) {
                            continue;
                        }
                        each.accept(recording(kind, host, recording, zone, false, null));
                    }
                    next = listed.next();
                } while (next != null);
            }
        }
    }

    /** The recording's details: every file Webex holds a link for, read now. */
    @Override
    public SourceRecording details(UUID connectionId, SourceRecording listed) {
        OAuthConnectionToken grant = tokens.grant(connectionId);
        WebexKind kind = WebexKind.fromWireName(grant.getGrantKind());
        WebexRecording details = fetch(connectionId, listed.userId(), listed.id());
        return recording(
                kind,
                hostOf(listed.userId()),
                details,
                RecordingNames.zone(grant.getTimeZone()),
                true,
                clock.instant());
    }

    private SourceRecording recording(
            WebexKind kind, String host, WebexRecording recording, ZoneId zone, boolean complete, Instant fetchedAt) {
        String hostFolder =
                kind == WebexKind.PERSONAL ? "" : company.getObject().hostFolder(host, recording);
        String parent = hostFolder + WebexNaming.yearMonthPath(recording.start(), zone) + "/";
        List<SourceFile> files = WebexNaming.files(recording).stream()
                .filter(f -> !complete || f.link() != null)
                .map(f -> new SourceFile(
                        fileId(recording.id(), f.id()),
                        f.name(),
                        f.kind(),
                        f.size() > 0 ? f.size() : -1,
                        recording.start(),
                        WebexNaming.contentType(f.extension()),
                        f.link()))
                .toList();
        return new SourceRecording(
                host == null ? WebexBrowseService.ME : host,
                recording.id(),
                recording.start(),
                parent,
                WebexNaming.folderName(recording, zone),
                files,
                complete,
                fetchedAt);
    }

    /** Asks for the first byte and reads the whole size off {@code Content-Range}. */
    @Override
    public long size(UUID connectionId, SourceRecording recording, SourceFile file) {
        try (WebexDownload download = download(connectionId, recording, file, "bytes=0-0")) {
            long size = download.totalSize();
            if (size < 0) {
                throw new WebexApiException(502, null, "Webex did not say how large " + file.name() + " is");
            }
            return size;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public RecordingDownload open(UUID connectionId, SourceRecording recording, SourceFile file, String range) {
        WebexDownload download = download(connectionId, recording, file, range);
        return new RecordingDownload(
                download.status(),
                download.body(),
                download.contentType(),
                download.contentLength(),
                download.contentRange(),
                download);
    }

    /**
     * Opens the file's link: the one the details brought while it is fresh, else a new one. A link
     * the download host refuses (expired early) is asked for once more. The link carries no token and
     * is opened outside {@link WebexClient}, so a refusal is the link's, never the grant's.
     */
    private WebexDownload download(UUID connectionId, SourceRecording recording, SourceFile file, String range) {
        boolean fresh = file.locator() != null
                && recording.fetchedAt() != null
                && recording.fetchedAt().isAfter(clock.instant().minus(LINKS_FRESH));
        if (fresh) {
            try {
                return api.openDownload(file.locator(), range);
            } catch (WebexApiException e) {
                if (e.status() != 401 && e.status() != 403) {
                    throw e;
                }
            }
        }
        WebexNaming.File current =
                WebexNaming.file(fetch(connectionId, recording.userId(), recording.id()), fileWord(file.id()));
        if (current == null || current.link() == null) {
            throw new WebexApiException(404, null, "Webex no longer offers " + file.name());
        }
        return api.openDownload(current.link(), range);
    }

    @Override
    public boolean trashesWholeRecordings() {
        return true;
    }

    /** Every file Webex holds a link for now, as archive file ids; empty when the recording is gone. */
    @Override
    public Optional<Set<String>> currentFileIds(UUID connectionId, ArchiveItem item) {
        WebexRecording details;
        try {
            details = fetch(connectionId, item.getSourceUserId(), item.getRecordingId());
        } catch (WebexApiException e) {
            if (e.isNotFound()) {
                return Optional.empty();
            }
            throw e;
        }
        if (!details.available()) {
            return Optional.empty();
        }
        Set<String> ids = new LinkedHashSet<>();
        for (WebexNaming.File f : WebexNaming.files(details)) {
            if (f.link() != null) {
                ids.add(fileId(details.id(), f.id()));
            }
        }
        return Optional.of(ids);
    }

    /** Moves the item's whole recording to the recycle bin; one Webex no longer has counts as moved. */
    @Override
    public void trash(UUID connectionId, ArchiveItem item) {
        String host = hostOf(item.getSourceUserId());
        try {
            webex.run(connectionId, (a, token) -> a.moveToRecycleBin(token, host, item.getRecordingId()));
        } catch (WebexApiException e) {
            if (!e.isNotFound()) {
                throw e;
            }
        }
    }

    /** Webex purges only from the recycle bin, so the recording goes there first. */
    @Override
    public void delete(UUID connectionId, ArchiveItem item) {
        trash(connectionId, item);
        String host = hostOf(item.getSourceUserId());
        try {
            webex.run(connectionId, (a, token) -> a.purge(token, host, item.getRecordingId()));
        } catch (WebexApiException e) {
            if (!e.isNotFound()) {
                throw e;
            }
        }
    }

    @Override
    public boolean isTransient(Throwable failure) {
        return failure instanceof WebexApiException webexError
                && (webexError.status() == 0 || webexError.status() == 429 || webexError.status() >= 500);
    }

    private WebexRecording fetch(UUID connectionId, String userId, String recordingId) {
        String host = hostOf(userId);
        return webex.call(connectionId, (a, token) -> a.getRecording(token, host, recordingId));
    }

    static String fileId(String recordingId, String word) {
        return recordingId + "/" + word;
    }

    private static String fileWord(String fileId) {
        return fileId.substring(fileId.lastIndexOf('/') + 1);
    }

    private static String hostOf(String userId) {
        return userId == null || WebexBrowseService.ME.equals(userId) ? null : userId;
    }
}
