package com.streamvessel.be.mcp.audit;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Where the next page of the log starts: the last row read, by time and then id. Not signed, because
 * every read is scoped to the signed-in user; a forged cursor reads nothing new.
 */
public record AuditLogCursor(Instant createdAt, UUID id) {

    /** The row's own values: Postgres keeps microseconds, so the time is cut to them. */
    public static AuditLogCursor after(AuditLogEntry entry) {
        return new AuditLogCursor(entry.getCreatedAt().truncatedTo(ChronoUnit.MICROS), entry.getId());
    }

    public String encode() {
        long micros = ChronoUnit.MICROS.between(Instant.EPOCH, createdAt);
        String plain = micros + ":" + id;
        return Base64.getUrlEncoder().withoutPadding().encodeToString(plain.getBytes(StandardCharsets.US_ASCII));
    }

    /** Null for a blank value (the first page); 400 for a malformed one. */
    public static AuditLogCursor decode(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            String plain = new String(Base64.getUrlDecoder().decode(value), StandardCharsets.US_ASCII);
            int colon = plain.indexOf(':');
            long micros = Long.parseLong(plain.substring(0, colon));
            UUID id = UUID.fromString(plain.substring(colon + 1));
            Instant createdAt = Instant.EPOCH.plus(micros, ChronoUnit.MICROS);
            if (!AuditLogFilter.isStorable(createdAt)) {
                throw new IllegalArgumentException("outside the stored years");
            }
            return new AuditLogCursor(createdAt, id);
        } catch (RuntimeException malformed) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "cursor is not one this server issued");
        }
    }
}
