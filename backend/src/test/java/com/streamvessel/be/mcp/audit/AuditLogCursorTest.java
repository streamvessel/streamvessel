package com.streamvessel.be.mcp.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.web.server.ResponseStatusException;

class AuditLogCursorTest {

    @Test
    void roundTripsAtMicrosecondPrecision() {
        AuditLogCursor cursor = new AuditLogCursor(Instant.parse("2026-12-15T10:15:30.123456Z"), UUID.randomUUID());

        assertThat(AuditLogCursor.decode(cursor.encode())).isEqualTo(cursor);
    }

    @Test
    void aRowsCursorDropsWhatPostgresDoesNotKeep() {
        AuditLogEntry entry = new AuditLogEntry();
        entry.setId(UUID.randomUUID());
        entry.setCreatedAt(Instant.parse("2026-12-15T10:15:30.123456789Z"));

        assertThat(AuditLogCursor.after(entry).createdAt()).isEqualTo(Instant.parse("2026-12-15T10:15:30.123456Z"));
    }

    @Test
    void blankMeansTheFirstPage() {
        assertThat(AuditLogCursor.decode(null)).isNull();
        assertThat(AuditLogCursor.decode(" ")).isNull();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "not base64!",
                "bm90LWEtY3Vyc29y",
                "MTIzOm5vdC1hLXV1aWQ",
                "LTkwMDAwMDAwMDAwMDAwMDAwMDA6MDAwMDAwMDAtMDAwMC0wMDAwLTAwMDAtMDAwMDAwMDAwMDAx"
            })
    void aMalformedCursorIsTheCallersMistake(String value) {
        assertThatThrownBy(() -> AuditLogCursor.decode(value))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("400");
    }
}
