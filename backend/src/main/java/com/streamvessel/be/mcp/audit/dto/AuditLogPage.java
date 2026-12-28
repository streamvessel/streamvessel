package com.streamvessel.be.mcp.audit.dto;

import java.util.List;

/**
 * One page of the log, newest first. No total: counting a whole range is an unbounded scan.
 *
 * @param nextCursor where the next page starts; null on the last page
 */
public record AuditLogPage(List<AuditLogEntryDto> items, String nextCursor) {}
