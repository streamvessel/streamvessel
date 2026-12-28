package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.SourceFile;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.recording.archive.ArchiveItem;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.api.ZoomDownload;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomRecordingPage;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

/**
 * Zoom as an archive source. A meeting is a recording; its files keep Zoom's ids, which are unique
 * across the account, and their names come from {@link ZoomNaming}, as the Explorer's do.
 */
@Component
@RequiredArgsConstructor
public class ZoomRecordingSource implements RecordingSource {

    public static final Set<String> KINDS =
            Set.of("VIDEO", "AUDIO", "TRANSCRIPT", "CHAT", "CAPTIONS", "TIMELINE", "OTHER");

    /** Zoom answers at most a month per listing; 30 days inclusive stays inside that. */
    static final int WINDOW_DAYS = 30;

    private static final int PAGE_SIZE = 300;

    private final ZoomClient zoom;
    private final ZoomTokenService tokens;
    private final ObjectProvider<CompanyZoom> company;

    @Override
    public Connector connector() {
        return Connector.ZOOM;
    }

    @Override
    public String displayName() {
        return "Zoom";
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
        return tokens.storedKind(connectionId) == ZoomKind.PERSONAL;
    }

    @Override
    public boolean offered(UUID connectionId) {
        return tokens.offered(connectionId);
    }

    @Override
    public boolean offersCompanies() {
        return tokens.offers(ZoomKind.COMPANY);
    }

    @Override
    public List<SourceUser> resolveUsers(UUID connectionId, List<String> users) {
        return company.getObject().resolveUsers(connectionId, users);
    }

    @Override
    public void walk(
            ArchiveRule rule, LocalDate from, LocalDate to, Instant notBefore, Consumer<SourceRecording> each) {
        UUID source = rule.getSourceConnectionId();
        if (tokens.kindOf(source) == ZoomKind.PERSONAL) {
            OAuthConnectionToken grant = tokens.grant(source);
            String id = grant.getExternalUserId() != null ? grant.getExternalUserId() : ZoomBrowseService.ME;
            ZoomArchiveUser me = new ZoomArchiveUser(id, null, RecordingNames.zone(grant.getTimeZone()));
            walkUser(source, ZoomBrowseService.ME, from, to, notBefore, m -> each.accept(recording("", me, m)));
            return;
        }
        CompanyZoom everyone = company.getObject();
        everyone.walkUsers(
                rule,
                user -> walkUser(
                        source,
                        user.id(),
                        from,
                        to,
                        notBefore,
                        m -> each.accept(recording(everyone.hostFolder(user, m), user, m))));
    }

    private void walkUser(
            UUID source, String listAs, LocalDate from, LocalDate to, Instant notBefore, Consumer<ZoomMeeting> each) {
        for (LocalDate start = from; !start.isAfter(to); start = start.plusDays(WINDOW_DAYS)) {
            LocalDate end = start.plusDays(WINDOW_DAYS - 1);
            LocalDate windowEnd = end.isAfter(to) ? to : end;
            LocalDate windowStart = start;
            String pageToken = null;
            do {
                String token = pageToken;
                ZoomRecordingPage page = zoom.call(
                        source, (api, t) -> api.listRecordings(t, listAs, windowStart, windowEnd, PAGE_SIZE, token));
                for (ZoomMeeting meeting : page.meetings()) {
                    if (meeting.startTime() != null && !meeting.startTime().isBefore(notBefore)) {
                        each.accept(meeting);
                    }
                }
                pageToken = page.nextPageToken();
            } while (pageToken != null);
        }
    }

    private static SourceRecording recording(String hostFolder, ZoomArchiveUser user, ZoomMeeting meeting) {
        Map<String, String> names = ZoomNaming.fileNames(meeting.files(), user.zone());
        String parent = hostFolder + ZoomNaming.yearMonthPath(meeting.startTime(), user.zone()) + "/";
        List<SourceFile> files = meeting.files().stream()
                .filter(f -> f.id() != null && f.completed())
                .map(f -> new SourceFile(
                        f.id(),
                        names.get(f.id()),
                        ZoomNaming.kind(f),
                        f.fileSize(),
                        f.recordingStart(),
                        contentType(f),
                        f.downloadUrl()))
                .toList();
        return new SourceRecording(
                user.id(),
                meeting.uuid(),
                meeting.startTime(),
                parent,
                ZoomNaming.folderName(meeting, user.zone()),
                files);
    }

    @Override
    public long size(UUID connectionId, SourceRecording recording, SourceFile file) {
        return Math.max(file.size(), 0);
    }

    @Override
    public RecordingDownload open(UUID connectionId, SourceRecording recording, SourceFile file, String range) {
        ZoomDownload download = zoom.call(connectionId, (api, token) -> api.openDownload(token, file.locator(), range));
        return new RecordingDownload(
                download.status(),
                download.body(),
                download.contentType(),
                download.contentLength(),
                download.contentRange(),
                download);
    }

    @Override
    public boolean trashesWholeRecordings() {
        return false;
    }

    /** A file Zoom no longer has (trashed or deleted by hand) counts as trashed. */
    @Override
    public void trash(UUID connectionId, ArchiveItem item) {
        try {
            zoom.run(connectionId, (api, token) -> api.trashFile(token, item.getRecordingId(), item.getFileId()));
        } catch (ZoomApiException e) {
            if (!e.isNotFound()) {
                throw e;
            }
        }
    }

    @Override
    public void delete(UUID connectionId, ArchiveItem item) {
        try {
            zoom.run(connectionId, (api, token) -> api.deleteFile(token, item.getRecordingId(), item.getFileId()));
        } catch (ZoomApiException e) {
            if (!e.isNotFound()) {
                throw e;
            }
        }
    }

    @Override
    public boolean isTransient(Throwable failure) {
        return failure instanceof ZoomApiException zoomError
                && (zoomError.status() == 0 || zoomError.status() == 429 || zoomError.status() >= 500);
    }

    private static String contentType(ZoomFile file) {
        return ZoomNaming.contentType(ZoomNaming.extension(file));
    }
}
