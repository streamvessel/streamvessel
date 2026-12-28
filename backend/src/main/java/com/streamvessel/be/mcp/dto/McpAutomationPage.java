package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * One page of automations, those needing attention first. {@code attention} and
 * {@code inactive} count every automation this token sees, not just this page.
 */
public record McpAutomationPage(
        List<McpAutomation> automations, int page, int size, long total, long attention, long inactive) {}
