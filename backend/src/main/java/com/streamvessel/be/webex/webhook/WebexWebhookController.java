package com.streamvessel.be.webex.webhook;

import com.streamvessel.be.webex.WebexProperties;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@code POST /webex/webhook?c=<connection id>}: public and CSRF-exempt
 * (WebexWebhookSecurityConfig), so the signature is the only thing standing between it and anyone.
 * Each connection registers its own webhook with its id in the target, so an event names the
 * connection it is for; the body is read raw, because the signature covers the exact bytes.
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class WebexWebhookController {

    static final String PATH = "/webex/webhook";
    static final int MAX_BODY_BYTES = 64 * 1024;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final WebexProperties properties;
    private final WebexWebhookService service;

    @PostMapping(PATH)
    public ResponseEntity<Void> receive(@RequestParam("c") String connection, HttpServletRequest request)
            throws IOException {
        if (!properties.receivesWebhooks()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        byte[] body = read(request.getInputStream());
        UUID connectionId;
        try {
            connectionId = UUID.fromString(connection);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        }
        // Each connection's webhook is signed with its own secret, derived from the connection id.
        String secret = WebexWebhookSignature.connectionSecret(properties.webhookSecret(), connectionId);
        if (!WebexWebhookSignature.verify(secret, request.getHeader("X-Spark-Signature"), body)) {
            log.warn("Refused a Webex webhook with a bad signature");
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        JsonNode event;
        try {
            event = JSON.readTree(body);
        } catch (RuntimeException e) {
            return ResponseEntity.badRequest().build();
        }
        service.handle(connectionId, event);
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
