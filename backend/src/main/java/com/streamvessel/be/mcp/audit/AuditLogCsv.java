package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.mcp.audit.dto.AuditLogEntryDto;
import java.io.IOException;
import java.io.Writer;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.List;

/** Writes log rows as RFC 4180 CSV. Every text cell goes through {@link #text}, which quotes it and makes it inert for spreadsheets. */
public final class AuditLogCsv {

    /** Written first so Excel reads the file as UTF-8. */
    private static final String BYTE_ORDER_MARK = "﻿";

    private static final List<String> COLUMNS = List.of(
            "time_utc",
            "action",
            "outcome",
            "duration_ms",
            "token_name",
            "token_kind",
            "token_id",
            "connection_name",
            "connection_id",
            "bucket",
            "object_key",
            "target",
            "entry_id");

    private static final String LINE_END = "\r\n";

    private AuditLogCsv() {}

    public static void writeHeader(Writer out) throws IOException {
        out.write(BYTE_ORDER_MARK);
        out.write(String.join(",", COLUMNS));
        out.write(LINE_END);
    }

    public static void writeRow(Writer out, AuditLogEntryDto entry) throws IOException {
        out.write(DateTimeFormatter.ISO_INSTANT.format(entry.createdAt().truncatedTo(ChronoUnit.MILLIS)));
        out.write(',');
        out.write(text(entry.action()));
        out.write(',');
        out.write(entry.outcome().name());
        out.write(',');
        out.write(Integer.toString(entry.durationMs()));
        out.write(',');
        out.write(text(entry.tokenName()));
        out.write(',');
        out.write(plain(entry.tokenKind()));
        out.write(',');
        out.write(plain(entry.tokenId()));
        out.write(',');
        out.write(text(entry.connectionName()));
        out.write(',');
        out.write(plain(entry.connectionId()));
        out.write(',');
        out.write(text(entry.bucket()));
        out.write(',');
        out.write(text(entry.objectKey()));
        out.write(',');
        out.write(text(entry.target()));
        out.write(',');
        out.write(entry.id().toString());
        out.write(LINE_END);
    }

    /** A quoted cell, made inert for spreadsheets; empty for null. */
    static String text(String value) {
        if (value == null) {
            return "";
        }
        String safe = startsLikeFormula(value) ? "'" + value : value;
        return '"' + safe.replace("\"", "\"\"") + '"';
    }

    private static String plain(Object value) {
        return value == null ? "" : value.toString();
    }

    private static boolean startsLikeFormula(String value) {
        if (value.isEmpty()) {
            return false;
        }
        char first = value.charAt(0);
        return first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r';
    }
}
