package com.streamvessel.be.controller;

import com.streamvessel.be.service.ReportRejectedException;
import com.streamvessel.be.util.LogThrottle;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * What every public endpoint under /support shares: a JSON-only body read as strict UTF-8, and
 * every refusal answered as {"error": code}, the shape the extension logs against. Public,
 * unauthenticated and CSRF-exempt — such an endpoint creates no session and grants nothing. Not
 * under /be/api/, which would make the frontend's interceptor attempt a login on a 401. A module
 * adds one by extending this and contributing an {@link AnonymousSupportEndpoint} bean.
 */
public abstract class PublicSupportController {

    /**
     * Floats stay BigDecimal so the validator sees a literal's real exponent. As a double, 1e-17000
     * becomes 0.0 and is indistinguishable from a legitimate zero — while the stored payload still
     * carries the literal, which jsonb refuses as outside Postgres numeric's range.
     */
    private static final ObjectMapper MAPPER = JsonMapper.builder()
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .build();

    private static final Duration STORAGE_ERROR_INTERVAL = Duration.ofMinutes(1);

    /** Named after the subclass, so each endpoint's lines keep their own logger. */
    private final Logger log = LoggerFactory.getLogger(getClass());

    /** A stack trace per request would be the loudest of the anonymous-reachable log paths. */
    private final LogThrottle storageErrorLog = new LogThrottle(STORAGE_ERROR_INTERVAL);

    /** Parses a body already decoded by {@link #decodeUtf8}; unparseable JSON is 400 invalid_body. */
    protected static JsonNode parse(String body) {
        try {
            return MAPPER.readTree(body);
        } catch (JacksonException e) {
            throw new ReportRejectedException(400, "invalid_body");
        }
    }

    /**
     * One strict decode, whose result is both what gets parsed and what gets stored. Jackson
     * auto-detects the charset, so parsing the bytes and storing a UTF-8 re-decode of them could
     * disagree: a UTF-16 body parsed clean, passed the validator's NUL walk on the decoded tree, and
     * then hit Postgres as a string full of NULs — an anonymous 500 on the insert, which is the very
     * thing that walk exists to prevent. Undecodable bytes are 400 invalid_body, the same code
     * malformed JSON gets: from the caller's side both mean "your body is not readable JSON".
     */
    protected static String decodeUtf8(byte[] rawBody) {
        CharsetDecoder decoder = StandardCharsets.UTF_8
                .newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            return decoder.decode(ByteBuffer.wrap(rawBody)).toString();
        } catch (CharacterCodingException e) {
            throw new ReportRejectedException(400, "invalid_body");
        }
    }

    /**
     * Checked here rather than declared as {@code consumes}: a consumes mismatch is raised during
     * handler mapping, before any handler method is bound, so a controller-local @ExceptionHandler
     * never sees it and the caller would get Boot's default error JSON instead of the {"error": …}
     * shape the extension logs against. The security property is unchanged — a cross-site
     * text/plain POST is refused before anything is parsed or stored; only the mechanism moves.
     *
     * {@code includes}, not {@code isCompatibleWith}: the latter also admits a wildcard type such
     * as {@code application}-slash-star, which is not what "requires application/json" says.
     */
    protected static void requireJson(HttpServletRequest request) {
        try {
            if (!MediaType.APPLICATION_JSON.includes(MediaType.parseMediaType(request.getContentType()))) {
                throw new ReportRejectedException(415, "unsupported_media_type");
            }
        } catch (InvalidMediaTypeException e) {
            // Absent and blank land here too: parseMediaType rejects an empty value before parsing.
            throw new ReportRejectedException(415, "unsupported_media_type");
        }
    }

    @ExceptionHandler(ReportRejectedException.class)
    protected ResponseEntity<Map<String, String>> rejected(ReportRejectedException e) {
        return ResponseEntity.status(e.getStatus()).body(Map.of("error", e.getCode()));
    }

    /**
     * An unparseable {@code Content-Type} header fails earlier than {@link #requireJson}: the
     * {@code byte[]} body is resolved by message-converter machinery that reads the header itself,
     * so the handler method is bound but its body never runs. Same body as {@link #requireJson} so
     * the two paths are indistinguishable to the caller.
     */
    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    protected ResponseEntity<Map<String, String>> unsupportedMediaType(HttpMediaTypeNotSupportedException e) {
        return ResponseEntity.status(415).body(Map.of("error", "unsupported_media_type"));
    }

    /**
     * An empty body fails during {@code @RequestBody} argument resolution, before the handler's own
     * checks run — same fall-through to Boot's default /error JSON that the other two handlers here
     * exist to prevent.
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    protected ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException e) {
        return ResponseEntity.badRequest().body(Map.of("error", "invalid_body"));
    }

    /** Boot's default /error JSON would otherwise break the shape the extension logs against. */
    @ExceptionHandler(DataAccessException.class)
    protected ResponseEntity<Map<String, String>> unavailable(DataAccessException e) {
        // Anonymously reachable and bounded by no ceiling: whatever lands here stored no row, so no
        // count rises. The validator refuses every payload known to get this far — this is for the
        // next one, and for a database that is simply down.
        if (storageErrorLog.allow(Instant.now())) {
            log.error("Support submission could not be stored", e);
        } else {
            log.debug("Support submission could not be stored: {}", e.toString());
        }
        return ResponseEntity.status(500).body(Map.of("error", "internal"));
    }
}
