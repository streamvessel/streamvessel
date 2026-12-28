package com.streamvessel.be.webhook.dto;

/**
 * Filter counts over all the caller's automations, regardless of the current filter.
 *
 * @param attention {@code pending_approval}, {@code failing} and {@code too_large}
 * @param inactive  {@code paused} and {@code disabled}
 */
public record AutomationCounts(long all, long attention, long inactive) {}
