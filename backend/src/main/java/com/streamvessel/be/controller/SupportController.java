package com.streamvessel.be.controller;

import com.streamvessel.be.service.ConnectionReportService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * The extension's connection reports. The extension has no session and sends no token, so the
 * endpoint is public and CSRF-exempt like every {@link PublicSupportController}.
 *
 * The body arrives as bytes because the payload is stored verbatim and the email attachment is
 * built from exactly what was sent: jsonb normalizes key order and drops duplicates, so anything
 * re-serialized from the parsed tree would no longer be the artifact support needs.
 */
@RestController
@RequestMapping("/support")
@RequiredArgsConstructor
public class SupportController extends PublicSupportController {

    private final ConnectionReportService connectionReportService;

    @PostMapping("/connection-report")
    public ResponseEntity<Map<String, String>> report(@RequestBody byte[] rawBody, HttpServletRequest request) {
        requireJson(request);
        String body = decodeUtf8(rawBody);
        String reportId = connectionReportService.submit(parse(body), body, rawBody, request.getRemoteAddr());
        return ResponseEntity.accepted().body(Map.of("reportId", reportId));
    }
}
