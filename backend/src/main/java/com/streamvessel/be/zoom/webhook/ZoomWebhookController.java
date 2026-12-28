package com.streamvessel.be.zoom.webhook;

import com.streamvessel.be.util.JsonNodes;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomProperties;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.time.Clock;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@code POST /zoom/webhook/{kind}}: public and CSRF-exempt (ZoomWebhookSecurityConfig), so the
 * signature is the only thing standing between it and anyone. The body is read raw, because the
 * signature covers the exact bytes Zoom sent, and capped, because nothing Zoom sends is large.
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class ZoomWebhookController {

    static final String PATH = "/zoom/webhook/{kind}";
    static final int MAX_BODY_BYTES = 64 * 1024;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final ZoomProperties properties;
    private final ZoomWebhookService service;
    private final Clock clock;

    @PostMapping(PATH)
    public ResponseEntity<?> receive(@PathVariable String kind, HttpServletRequest request) throws IOException {
        ZoomKind zoomKind = ZoomKind.parse(kind).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        ZoomProperties.App app = properties.app(zoomKind);
        if (!app.configured() || !app.receivesWebhooks()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        byte[] body = read(request.getInputStream());
        boolean valid = ZoomWebhookSignature.verify(
                app.webhookSecretToken(),
                request.getHeader("x-zm-signature"),
                request.getHeader("x-zm-request-timestamp"),
                body,
                clock.instant());
        if (!valid) {
            log.warn("Refused a Zoom webhook with a bad signature or timestamp ({})", zoomKind.wireName());
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        JsonNode event;
        try {
            event = JSON.readTree(body);
        } catch (RuntimeException e) {
            return ResponseEntity.badRequest().build();
        }
        if ("endpoint.url_validation".equals(JsonNodes.text(event.get("event")))) {
            String plainToken = JsonNodes.text(event.path("payload").get("plainToken"));
            if (plainToken == null) {
                return ResponseEntity.badRequest().build();
            }
            return ResponseEntity.ok(Map.of(
                    "plainToken",
                    plainToken,
                    "encryptedToken",
                    ZoomWebhookSignature.encryptToken(app.webhookSecretToken(), plainToken)));
        }
        service.handle(zoomKind, event);
        return ResponseEntity.ok().build();
    }

    private static byte[] read(InputStream in) throws IOException {
        byte[] body = in.readNBytes(MAX_BODY_BYTES + 1);
        if (body.length > MAX_BODY_BYTES) {
            throw new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE);
        }
        return body;
    }
}
