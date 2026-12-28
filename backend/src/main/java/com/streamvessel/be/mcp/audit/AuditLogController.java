package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.mcp.audit.dto.AuditLogPage;
import com.streamvessel.be.service.AuthService;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The signed-in account's audit log: a page at a time, the actions it holds, and the filtered range
 * as CSV. See docs/design-notes/audit-log.md.
 */
@RestController
@RequestMapping("/api/mcp/audit-log")
@RequiredArgsConstructor
public class AuditLogController {

    /** Set on an export the row cap cut short, so the web app can say so. */
    public static final String TRUNCATED_HEADER = "X-Audit-Log-Truncated";

    private static final DateTimeFormatter FILE_DATE =
            DateTimeFormatter.ofPattern("yyyy-MM-dd").withZone(ZoneOffset.UTC);

    private final AuthService authService;
    private final AuditLogReader reader;
    private final AuditLogCsvExport export;
    private final Clock clock;

    @GetMapping
    public AuditLogPage page(
            @RequestParam(required = false) Instant from,
            @RequestParam(required = false) Instant to,
            @RequestParam(required = false) List<String> action,
            @RequestParam(required = false) List<String> outcome,
            @RequestParam(required = false) List<String> tokenId,
            @RequestParam(required = false) List<String> connectionId,
            @RequestParam(required = false) String bucket,
            @RequestParam(required = false) String q,
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer size) {
        var user = authService.getUser();
        AuditLogFilter filter =
                AuditLogFilter.of(from, to, action, outcome, tokenId, connectionId, bucket, q, clock.instant());
        return reader.page(user, filter, AuditLogCursor.decode(cursor), size);
    }

    /** The actions recorded in the range, sorted, for the Action filter. */
    @GetMapping("/actions")
    public List<String> actions(
            @RequestParam(required = false) Instant from, @RequestParam(required = false) Instant to) {
        var user = authService.getUser();
        AuditLogFilter filter = AuditLogFilter.of(from, to, null, null, null, null, null, null, clock.instant());
        return reader.actions(user.getId(), filter);
    }

    /**
     * The filtered log as CSV, newest first, up to the configured cap. A failure part way through
     * drops the connection rather than ending a short file cleanly.
     */
    @GetMapping("/export")
    public void export(
            @RequestParam(required = false) Instant from,
            @RequestParam(required = false) Instant to,
            @RequestParam(required = false) List<String> action,
            @RequestParam(required = false) List<String> outcome,
            @RequestParam(required = false) List<String> tokenId,
            @RequestParam(required = false) List<String> connectionId,
            @RequestParam(required = false) String bucket,
            @RequestParam(required = false) String q,
            HttpServletResponse response)
            throws IOException {
        var user = authService.getUser();
        Instant now = clock.instant();
        AuditLogFilter filter = AuditLogFilter.of(from, to, action, outcome, tokenId, connectionId, bucket, q, now);
        // Claimed before anything reads the log, so a request refused with 429 costs no query.
        if (!export.start(user.getId())) {
            response.setHeader(HttpHeaders.RETRY_AFTER, "10");
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "an export is already running");
        }
        try {
            boolean truncated = export.truncates(user.getId(), filter);
            String fileName = "activity-log_" + FILE_DATE.format(filter.from()) + "_"
                    + FILE_DATE.format(filter.to() == null ? now : filter.to()) + ".csv";
            response.setContentType("text/csv; charset=utf-8");
            response.setHeader(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + fileName + "\"");
            response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader(TRUNCATED_HEADER, Boolean.toString(truncated));
            export.write(user, filter, response.getOutputStream());
        } finally {
            export.finish(user.getId());
        }
    }
}
