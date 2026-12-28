package com.streamvessel.be.webhook.dto;

import java.util.List;

/**
 * {@code GET /api/webhooks}: one page, those needing attention first, then by name.
 *
 * @param total matches across all pages
 */
public record AutomationPage(List<AutomationResponse> items, int page, int size, long total, AutomationCounts counts) {}
