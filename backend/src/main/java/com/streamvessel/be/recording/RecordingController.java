package com.streamvessel.be.recording;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.recording.archive.ArchiveRuleDto;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.recording.dto.AuthorizeRequest;
import com.streamvessel.be.recording.dto.AuthorizeResponse;
import com.streamvessel.be.recording.dto.CompleteRequest;
import com.streamvessel.be.recording.dto.LinkResponse;
import com.streamvessel.be.recording.dto.MeetingDto;
import com.streamvessel.be.recording.dto.MeetingsResponse;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.recording.dto.YearsResponse;
import com.streamvessel.be.recording.oauth.OAuthConnectService;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.servlet.HandlerMapping;

/**
 * The routes every recordings provider answers alike: connecting an account, browsing its recordings
 * and its archive rule. Owner only. Each provider subclasses it under its own path and adds the
 * routes where the providers differ. {@code meeting} is always a query parameter, never a path
 * segment, because a Zoom meeting UUID can hold a {@code /}.
 */
public abstract class RecordingController {

    private final Connector connector;
    private final String availabilityPath;
    private final AuthService authService;
    private final OAuthConnectService<?> connectService;
    private final RecordingBrowseService browseService;
    private final ArchiveService archiveService;

    protected RecordingController(
            Connector connector,
            String availabilityPath,
            AuthService authService,
            OAuthConnectService<?> connectService,
            RecordingBrowseService browseService,
            ArchiveService archiveService) {
        this.connector = connector;
        this.availabilityPath = availabilityPath;
        this.authService = authService;
        this.connectService = connectService;
        this.browseService = browseService;
        this.archiveService = archiveService;
    }

    /** The content type an extension implies, or null for one the provider's naming does not know. */
    protected abstract String contentType(String extension);

    /** Runs before every handler: with no app of the provider configured, every route but availability is 404. */
    @ModelAttribute
    void requireConfigured(HttpServletRequest request) {
        Object route = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
        if (!availabilityPath.equals(route)) {
            connectService.requireConfigured();
        }
    }

    @PostMapping("/authorize")
    public AuthorizeResponse authorize(@RequestBody @Valid AuthorizeRequest request) {
        return connectService.authorize(userId(), request.kind(), request.redirectUri(), request.connectionId());
    }

    @PostMapping("/connections")
    public ResponseEntity<S3ConnectionDto> connect(@RequestBody @Valid CompleteRequest request) {
        S3ConnectionDto created =
                connectService.complete(userId(), request.code(), request.state(), request.connectionName());
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @GetMapping("/{connectionId}/users")
    public UsersResponse users(@PathVariable UUID connectionId, @RequestParam(required = false) String pageToken) {
        return browseService.users(userId(), connectionId, pageToken);
    }

    @GetMapping("/{connectionId}/years")
    public YearsResponse years(@PathVariable UUID connectionId, @RequestParam(required = false) String user) {
        return browseService.years(userId(), connectionId, user);
    }

    @GetMapping("/{connectionId}/months")
    public MonthsResponse months(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam int year,
            @RequestParam(defaultValue = "false") boolean trash) {
        return browseService.months(userId(), connectionId, user, year, trash);
    }

    @GetMapping("/{connectionId}/meetings")
    public MeetingsResponse meetings(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam int year,
            @RequestParam int month,
            @RequestParam(defaultValue = "false") boolean trash,
            @RequestParam(required = false) String pageToken) {
        return browseService.meetings(userId(), connectionId, user, year, month, trash, pageToken);
    }

    @GetMapping("/{connectionId}/meeting")
    public MeetingDto meeting(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting) {
        return browseService.meeting(userId(), connectionId, user, meeting);
    }

    @GetMapping("/{connectionId}/file/link")
    public LinkResponse fileLink(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting,
            @RequestParam String file) {
        return new LinkResponse(browseService.fileLink(userId(), connectionId, user, meeting, file));
    }

    /**
     * Streams the file from the provider, passing a {@code Range} on and its partial answer back.
     * Written straight to the response: a {@code Resource} return would have Spring try to apply
     * the range a second time over a stream it cannot seek.
     */
    @GetMapping("/{connectionId}/file/content")
    public void fileContent(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting,
            @RequestParam String file,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String range,
            HttpServletResponse response)
            throws IOException {
        NamedRecordingDownload named = browseService.fileContent(userId(), connectionId, user, meeting, file, range);
        try (var download = named.download()) {
            response.setStatus(download.status());
            String known = contentType(named.extension());
            String type = known != null
                    ? known
                    : download.contentType() != null
                            ? download.contentType()
                            : MediaType.APPLICATION_OCTET_STREAM_VALUE;
            response.setHeader(HttpHeaders.CONTENT_TYPE, type);
            if (download.contentLength() >= 0) {
                response.setContentLengthLong(download.contentLength());
            }
            if (download.contentRange() != null) {
                response.setHeader(HttpHeaders.CONTENT_RANGE, download.contentRange());
            }
            response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
            if (named.name() != null) {
                response.setHeader(
                        HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment()
                                .filename(named.name(), StandardCharsets.UTF_8)
                                .build()
                                .toString());
            }
            OutputStream out = response.getOutputStream();
            download.body().transferTo(out);
            out.flush();
        }
    }

    @DeleteMapping("/{connectionId}/meeting")
    public ResponseEntity<Void> trashMeeting(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting) {
        browseService.trashMeeting(userId(), connectionId, user, meeting);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{connectionId}/archive")
    public ArchiveRuleDto archive(@PathVariable UUID connectionId) {
        return archiveService.get(userId(), connectionId, connector);
    }

    @PutMapping("/{connectionId}/archive")
    public ArchiveRuleDto saveArchive(@PathVariable UUID connectionId, @RequestBody ArchiveRuleDto rule) {
        return archiveService.save(userId(), connectionId, connector, rule);
    }

    @DeleteMapping("/{connectionId}/archive")
    public ResponseEntity<Void> deleteArchive(@PathVariable UUID connectionId) {
        archiveService.delete(userId(), connectionId, connector);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{connectionId}/archive/run")
    public ResponseEntity<Void> runArchive(@PathVariable UUID connectionId) {
        archiveService.runNow(userId(), connectionId, connector);
        return ResponseEntity.accepted().build();
    }

    protected Long userId() {
        return authService.getUser().getId();
    }
}
