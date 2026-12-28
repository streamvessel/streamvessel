package com.streamvessel.be.mcp.audit;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.audit.dto.AuditLogEntryDto;
import com.streamvessel.be.mcp.token.McpTokenKind;
import java.io.IOException;
import java.io.StringWriter;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AuditLogCsvTest {

    private static final UUID ENTRY = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private static final UUID TOKEN = UUID.fromString("00000000-0000-0000-0000-000000000002");
    private static final UUID CONNECTION = UUID.fromString("00000000-0000-0000-0000-000000000003");

    @Test
    void theHeaderStartsWithAByteOrderMarkAndEndsWithCrLf() throws IOException {
        StringWriter out = new StringWriter();

        AuditLogCsv.writeHeader(out);

        assertThat(out.toString())
                .isEqualTo("﻿time_utc,action,outcome,duration_ms,token_name,token_kind,token_id,"
                        + "connection_name,connection_id,bucket,object_key,target,entry_id\r\n");
    }

    @Test
    void aRowCarriesEveryColumnInOrderWithTimeInUtc() throws IOException {
        StringWriter out = new StringWriter();

        AuditLogCsv.writeRow(out, entry("reports/2026 Q4.pdf", "other/copy.pdf"));

        assertThat(out.toString())
                .isEqualTo("2026-12-15T10:15:30.123Z,\"read_object\",OK,42,\"Claude\",OAUTH,"
                        + TOKEN + ",\"Backups\"," + CONNECTION + ",\"bucket\",\"reports/2026 Q4.pdf\","
                        + "\"other/copy.pdf\"," + ENTRY + "\r\n");
    }

    @Test
    void quotesAreDoubledAndLineBreaksStayInsideTheCell() {
        assertThat(AuditLogCsv.text("a \"b\",\r\nc")).isEqualTo("\"a \"\"b\"\",\r\nc\"");
    }

    @ParameterizedTest
    @ValueSource(strings = {"=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx"})
    void aCellThatStartsLikeAFormulaIsMadeInert(String value) {
        assertThat(AuditLogCsv.text(value)).isEqualTo("\"'" + value + "\"");
    }

    @Test
    void anEmptyOrMissingValueIsAnEmptyCell() {
        assertThat(AuditLogCsv.text(null)).isEmpty();
        assertThat(AuditLogCsv.text("")).isEqualTo("\"\"");
    }

    @Test
    void aRowWithoutTokenOrConnectionLeavesThoseCellsEmpty() throws IOException {
        StringWriter out = new StringWriter();
        AuditLogEntryDto entry = new AuditLogEntryDto(
                ENTRY,
                Instant.parse("2026-12-15T10:15:30Z"),
                "trusted_redirect_uri_added",
                AuditOutcome.OK,
                0,
                null,
                null,
                null,
                false,
                null,
                null,
                null,
                null,
                "https://app.example/callback");

        AuditLogCsv.writeRow(out, entry);

        assertThat(out.toString())
                .isEqualTo("2026-12-15T10:15:30Z,\"trusted_redirect_uri_added\",OK,0,,,,,,,,"
                        + "\"https://app.example/callback\"," + ENTRY + "\r\n");
    }

    private static AuditLogEntryDto entry(String key, String target) {
        return new AuditLogEntryDto(
                ENTRY,
                Instant.parse("2026-12-15T10:15:30.123456Z"),
                "read_object",
                AuditOutcome.OK,
                42,
                TOKEN,
                "Claude",
                McpTokenKind.OAUTH,
                false,
                CONNECTION,
                "Backups",
                "bucket",
                key,
                target);
    }
}
