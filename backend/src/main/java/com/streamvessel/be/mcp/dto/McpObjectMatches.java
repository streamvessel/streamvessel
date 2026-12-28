package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * What find_objects found.
 *
 * @param objects   the matches, in the order the backend returned them.
 * @param scanned   keys examined, matched or not — the cost of the call, not the size of the answer.
 * @param truncated the search stopped before the end of the prefix, so more may match.
 * @param note      plain-language summary the model should relay verbatim.
 */
public record McpObjectMatches(List<McpObjectEntry> objects, int scanned, boolean truncated, String note) {}
